package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/model"
)

const sshUsage = `sophia-cli ssh — connect to a paired Sophia execution environment

Usage:
  sophia-cli ssh environments [--json]
  sophia-cli ssh connect --env <id> [--user <name>] [--identity <path>] [--batch] [-- <command>]
  sophia-cli ssh proxy --env <id>

The connect command runs native OpenSSH with per-invocation options.
The proxy command is an OpenSSH ProxyCommand. Its stdout is the SSH byte stream.
`

func runSSHGroup(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, sshUsage)
		return errUsage
	}
	switch args[0] {
	case "environments":
		return cmdSSHEnvironments(args[1:])
	case "connect":
		return cmdSSHConnect(args[1:])
	case "proxy":
		return cmdSSHProxy(args[1:])
	case "-h", "--help", "help":
		fmt.Print(sshUsage)
		return nil
	default:
		fmt.Fprintf(os.Stderr, "unknown ssh command %q\n\n%s", args[0], sshUsage)
		return errUsage
	}
}

func cmdSSHEnvironments(args []string) error {
	fs := flag.NewFlagSet("environments", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "print the remote environment list as JSON")
	fs.Usage = usageFor("ssh", fs, "environments [--json]", "List permitted remote execution environments and SSH relay support.")
	if err := parseFlagsNoArgs(fs, args); err != nil {
		return err
	}
	body, err := newClient().do(context.Background(), http.MethodGet, "/api/v1/terminal/environments", nil)
	if err != nil {
		return err
	}
	response, err := decode[struct {
		Environments []model.ExecutionEnvironment `json:"environments"`
	}](body)
	if err != nil {
		return err
	}
	environments := slices.DeleteFunc(response.Environments, func(environment model.ExecutionEnvironment) bool {
		return environment.ID == model.LocalEnvironmentID
	})
	if *asJSON {
		if environments == nil {
			environments = []model.ExecutionEnvironment{}
		}
		return printJSON(environments)
	}
	for _, environment := range environments {
		capability := "-"
		if slices.Contains(environment.Capabilities, daemon.OpSSH) {
			capability = "ssh"
		}
		fmt.Printf("%s\t%s\t%s\t%s\n", environment.ID, environment.Name, environment.Status, capability)
	}
	return nil
}

func cmdSSHConnect(args []string) error {
	fs := flag.NewFlagSet("connect", flag.ContinueOnError)
	environment := fs.String("env", "", "paired execution environment ID")
	user := fs.String("user", "", "remote SSH user (default: current user)")
	identity := fs.String("identity", "", "SSH identity file")
	config := fs.String("ssh-config", "none", "optional OpenSSH client configuration file")
	batch := fs.Bool("batch", false, "use OpenSSH batch mode for non-interactive authentication")
	fs.Usage = usageFor("ssh", fs, "connect --env <id> [flags] [-- <command>]",
		"Start an interactive SSH shell or execute a command with the native SSH client.")
	if err := fs.Parse(args); err != nil {
		return err
	}
	id, err := sshEnvironmentID(*environment)
	if err != nil {
		return err
	}
	binary, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate sophia-cli for SSH ProxyCommand: %w", err)
	}
	hostAlias := "sophia-" + id
	proxyArgs := []string{"ssh", "proxy", "--env", id}
	proxyCommand := formatSSHProxyCommand(strings.ReplaceAll(binary, "%", "%%"), proxyArgs)
	sshArgs := []string{"-F", *config, "-o", "HostKeyAlias=" + hostAlias, "-o", "ProxyCommand=" + proxyCommand}
	if *user != "" {
		sshArgs = append(sshArgs, "-l", *user)
	}
	if *identity != "" {
		sshArgs = append(sshArgs, "-i", *identity)
	}
	if *batch {
		sshArgs = append(sshArgs, "-o", "BatchMode=yes")
	}
	sshArgs = append(sshArgs, "--", hostAlias)
	sshArgs = append(sshArgs, fs.Args()...)
	command := executil.Command("ssh", sshArgs...)
	command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
	return command.Run()
}

func sshEnvironmentID(value string) (string, error) {
	id := strings.TrimSpace(value)
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return "", errors.New("--env requires a paired remote environment ID from sophia-cli ssh environments")
	}
	for _, character := range id {
		if !((character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') || character == '-' || character == '_') {
			return "", fmt.Errorf("invalid SSH environment ID %q; use the ID from sophia-cli ssh environments", id)
		}
	}
	return id, nil
}
