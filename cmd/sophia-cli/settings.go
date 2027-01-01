package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/fanlv/sophia/backend/types/model"
)

const settingsUsage = `sophia-cli settings — read and update Sophia settings

Usage:
  sophia-cli settings list
  sophia-cli settings get <section> [flags]
  sophia-cli settings set <section> --file <path|-> [flags]
  sophia-cli settings patch provider-env --file <path|-> --provider <id> [--env <id>]

Use list to find sections and their supported commands. Use <command>
<section> --help for that section's flags. Reads and updates return JSON.
`

type settingsScope int

const (
	settingsInstance settingsScope = iota
	settingsAgent
	settingsEnvironment
	settingsProviderCatalog
	settingsProvider
	settingsPrompt
)

type settingsTarget struct {
	id, env, provider, key string
}

type settingsRoute struct {
	path   string
	remote string
}

func (r settingsRoute) resolve(target settingsTarget) string {
	path := r.path
	if r.remote != "" && target.env != model.LocalEnvironmentID {
		path = r.remote
	}
	suffix := ""
	if target.id != "" {
		suffix = "/" + url.PathEscape(target.id)
	}
	return "/api/v1" + strings.NewReplacer(
		"{idPath}", suffix,
		"{env}", url.PathEscape(target.env),
		"{provider}", url.PathEscape(target.provider),
	).Replace(path)
}

type settingsUpdate struct {
	method string
	route  settingsRoute
	input  func() any
	fields string
}

type settingsSection struct {
	name, description string
	scope             settingsScope
	read              settingsRoute
	update            settingsUpdate
	patch             settingsUpdate
}

func runSettingsGroup(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, settingsUsage)
		return errUsage
	}
	switch args[0] {
	case "-h", "--help", "help":
		fmt.Print(settingsUsage)
		return nil
	case "list":
		fs := flag.NewFlagSet("list", flag.ContinueOnError)
		fs.Usage = usageFor("settings", fs, "list", "List available settings sections.")
		if err := parseFlagsNoArgs(fs, args[1:]); err != nil {
			return err
		}
		for _, section := range settingsSections {
			commands := "get"
			if section.update.input != nil {
				commands += ", set"
			}
			if section.patch.input != nil {
				commands += ", patch"
			}
			fmt.Printf("%-20s %-16s %s\n", section.name, commands, section.description)
		}
		return nil
	case "get", "set", "patch":
		if len(args) == 2 && (args[1] == "-h" || args[1] == "--help") {
			fmt.Print(settingsUsage)
			return nil
		}
		if len(args) < 2 {
			fmt.Fprint(os.Stderr, settingsUsage)
			return errUsage
		}
		for _, section := range settingsSections {
			if section.name == args[1] {
				return runSettingsSection(args[0], section, args[2:])
			}
		}
		return fmt.Errorf("unknown settings section %q; run sophia-cli settings list", args[1])
	default:
		fmt.Fprintf(os.Stderr, "unknown settings command %q\n\n%s", args[0], settingsUsage)
		return errUsage
	}
}

func runSettingsSection(command string, section settingsSection, args []string) error {
	write := command != "get"
	update := section.update
	if command == "patch" {
		update = section.patch
	}
	if write && update.input == nil {
		return fmt.Errorf("settings section %q does not support %s", section.name, command)
	}
	var target settingsTarget
	var file string
	fs := flag.NewFlagSet(section.name, flag.ContinueOnError)
	synopsis := command + " " + section.name
	description := section.description
	if write {
		fs.StringVar(&file, "file", "", "JSON file, or - to read stdin (required)")
		synopsis += " --file <path|->"
		description += "\n\nJSON input uses " + update.fields + "."
	}
	switch section.scope {
	case settingsAgent:
		fs.StringVar(&target.id, "id", "", "Agent ID (required)")
		synopsis += " --id <agent-id>"
	case settingsEnvironment:
		if write {
			fs.StringVar(&target.id, "id", "", "execution environment ID (required)")
			synopsis += " --id <environment-id>"
		} else {
			fs.StringVar(&target.id, "id", "", "execution environment ID (omit to list)")
			synopsis += " [--id <environment-id>]"
		}
	case settingsProvider, settingsProviderCatalog:
		if section.scope == settingsProvider {
			fs.StringVar(&target.provider, "provider", "", "AI Provider ID (required)")
			synopsis += " --provider <provider-id>"
		}
		fs.StringVar(&target.env, "env", model.LocalEnvironmentID, "execution environment ID")
		synopsis += " [--env <environment-id>]"
	case settingsPrompt:
		fs.StringVar(&target.key, "key", "", "prompt key (group_chat_prompt, SOUL, USER, or MEMORY)")
		synopsis += " --key <prompt-key>"
	}
	fs.Usage = usageFor("settings", fs, synopsis, description)
	if err := parseFlagsNoArgs(fs, args); err != nil {
		return err
	}
	if err := target.validate(section.scope, write); err != nil {
		return err
	}

	ctx := context.Background()
	if !write {
		method := http.MethodGet
		var body any
		if section.scope == settingsPrompt {
			method = http.MethodPost
			body = model.GetPromptRequest{Key: target.key}
		}
		raw, err := newClient().do(ctx, method, section.read.resolve(target), body)
		if err != nil {
			return err
		}
		return printSettingsRead(section.name, target, raw)
	}

	if file == "" {
		return fmt.Errorf("--file is required; pass a JSON file or use --file - for stdin")
	}
	raw, err := readRawInput(file)
	if err != nil {
		return fmt.Errorf("read settings JSON: %w", err)
	}
	body, err := decodeSettingsUpdate(raw, update.input(), target)
	if err != nil {
		return err
	}
	route := update.route
	if route.path == "" {
		route = section.read
	}
	response, err := newClient().do(ctx, update.method, route.resolve(target), body)
	if err != nil {
		return err
	}
	return printRawJSON(response)
}

func (t settingsTarget) validate(scope settingsScope, write bool) error {
	switch scope {
	case settingsAgent:
		return validateSettingsID("--id", t.id)
	case settingsEnvironment:
		if write || t.id != "" {
			return validateSettingsID("--id", t.id)
		}
	case settingsProvider:
		if err := validateSettingsID("--provider", t.provider); err != nil {
			return err
		}
		return validateSettingsID("--env", t.env)
	case settingsProviderCatalog:
		return validateSettingsID("--env", t.env)
	case settingsPrompt:
		switch t.key {
		case "group_chat_prompt", "SOUL", "USER", "MEMORY":
			return nil
		default:
			return fmt.Errorf("--key must be group_chat_prompt, SOUL, USER, or MEMORY")
		}
	}
	return nil
}

func validateSettingsID(flagName, value string) error {
	if value == "" || strings.TrimSpace(value) != value || value == "." || value == ".." || strings.ContainsAny(value, "/\\") {
		return fmt.Errorf("%s must be a valid ID", flagName)
	}
	return nil
}

func newSettingsInput[T any]() any { return new(T) }

func decodeSettingsUpdate(raw []byte, body any, target settingsTarget) (any, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, fmt.Errorf("parse settings JSON: %w", err)
	}
	if len(fields) == 0 {
		return nil, fmt.Errorf("settings JSON must be a nonempty object")
	}
	for field, value := range fields {
		if bytes.Equal(value, []byte("null")) {
			return nil, fmt.Errorf("settings field %q cannot be null", field)
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(body); err != nil {
		return nil, fmt.Errorf("parse settings JSON: %w", err)
	}
	switch request := body.(type) {
	case *model.AgentSettingsRequest:
		if request.ExpectedVersion == 0 || len(fields) < 2 {
			return nil, fmt.Errorf("provide expectedVersion from the Agent's current version and at least one field to update")
		}
	case *agentRoleSettingsUpdate:
		if len(request.AgentIDs) == 0 {
			return nil, fmt.Errorf("provide at least one role in agentIds")
		}
	case *model.SaveMessagePresetsRequest:
		if strings.TrimSpace(request.Revision) == "" || request.Messages == nil {
			return nil, fmt.Errorf("provide the current revision and the complete messages array (use [] to clear the list)")
		}
	case *promptSettingsUpdate:
		return model.SavePromptRequest{Key: target.key, Prompt: request.Prompt}, nil
	}
	return body, nil
}
