package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"golang.org/x/term"
)

var version = "dev"

const help = `Usage: sophia-daemon-cli [--state-dir DIR] <command>

  pair --server URL     Connect using a one-time pairing code.
  run                   Run the paired daemon in the foreground.
  status                Show the saved pairing and host details.
  service <action>      install, start, stop, status, logs, or uninstall.
  version               Print the daemon version.

Use pair --code-stdin for unattended setup and --trust-host HOST when
the configured entry redirects to another hostname.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, context.Canceled) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	root := flag.NewFlagSet("sophia-daemon-cli", flag.ContinueOnError)
	stateDir := root.String("state-dir", "", "directory for pairing state")
	root.Usage = func() { fmt.Fprint(root.Output(), help) }
	if err := root.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if root.NArg() == 0 || root.Arg(0) == "help" {
		root.Usage()
		return nil
	}
	if root.Arg(0) == "version" {
		fmt.Println(version)
		return nil
	}
	if *stateDir == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		*stateDir = filepath.Join(dir, "sophia-daemon")
	}
	dir, err := filepath.Abs(*stateDir)
	if err != nil {
		return err
	}
	if os.Geteuid() == 0 {
		return fmt.Errorf("run sophia-daemon-cli as the user that will execute tasks")
	}
	configFile := filepath.Join(dir, "pairing.json")
	config, loadErr := loadConfig(configFile)
	switch root.Arg(0) {
	case "pair":
		if loadErr != nil && !errors.Is(loadErr, os.ErrNotExist) {
			return loadErr
		}
		return pair(ctx, root.Args()[1:], configFile, config)
	case "run":
		if loadErr != nil {
			return fmt.Errorf("load daemon pairing: %w", loadErr)
		}
		worker, err := daemon.NewRunner(ctx, dir)
		if err != nil {
			return err
		}
		return (daemon.Client{}).Run(ctx, config, worker, daemon.HostInfo(version))
	case "status":
		if loadErr != nil {
			return fmt.Errorf("load daemon pairing: %w", loadErr)
		}
		return json.NewEncoder(os.Stdout).Encode(struct {
			Environment string       `json:"environmentId"`
			Server      string       `json:"server"`
			Host        daemon.Hello `json:"host"`
		}{config.EnvironmentID, config.Server, daemon.HostInfo(version)})
	case "service":
		if root.NArg() != 2 {
			return fmt.Errorf("specify one service action: install, start, stop, status, logs, or uninstall")
		}
		if root.Arg(1) == "install" && loadErr != nil {
			return fmt.Errorf("pair this daemon before installing its service: %w", loadErr)
		}
		return service(ctx, root.Arg(1), dir)
	default:
		return fmt.Errorf("unknown command %q", root.Arg(0))
	}
}

func pair(ctx context.Context, args []string, file string, previous daemon.ClientConfig) error {
	flags := flag.NewFlagSet("pair", flag.ContinueOnError)
	server := flags.String("server", previous.Server, "Sophia HTTPS entry address")
	codeStdin := flags.Bool("code-stdin", false, "read the pairing code from standard input")
	trustHost := flags.String("trust-host", "", "explicitly trust a redirected hostname")
	replace := flags.Bool("replace", false, "replace the existing pairing after successful enrollment")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || *server == "" {
		return errors.New("pair requires --server URL")
	}
	if previous.EnvironmentID != "" && !*replace {
		return errors.New("daemon already paired; use --replace to enroll again")
	}
	config := daemon.ClientConfig{Server: strings.TrimSpace(*server)}
	if *trustHost != "" {
		host := strings.ToLower(strings.TrimSpace(*trustHost))
		parsed, err := url.Parse("https://" + host)
		if err != nil || parsed.Hostname() != host || parsed.Host != host {
			return errors.New("--trust-host must be a hostname without a port or path")
		}
		config.TrustedHosts = []string{host}
	}

	var code string
	if *codeStdin {
		data, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
		if err != nil {
			return err
		}
		code = strings.TrimSpace(string(data))
	} else {
		fmt.Fprint(os.Stderr, "Pairing code: ")
		data, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return fmt.Errorf("read pairing code: %w", err)
		}
		code = strings.TrimSpace(string(data))
		clear(data)
	}
	if code == "" {
		return errors.New("pairing code is required")
	}
	confirm := func(host string) error {
		if *codeStdin {
			return fmt.Errorf("Sophia redirected to %q; rerun with --trust-host after confirming the address", host)
		}
		fmt.Fprintf(os.Stderr, "Trust Sophia redirect to %s? [y/N] ", host)
		answer, _ := bufio.NewReader(os.Stdin).ReadString('\n')
		if !strings.EqualFold(strings.TrimSpace(answer), "y") {
			return errors.New("redirect host was not accepted")
		}
		return nil
	}
	if err := (daemon.Client{}).Pair(ctx, &config, code, daemon.HostInfo(version), confirm); err != nil {
		return err
	}
	if err := saveConfig(file, config); err != nil {
		return err
	}
	fmt.Printf("Paired as %s\n", config.EnvironmentID)
	return nil
}

func loadConfig(file string) (daemon.ClientConfig, error) {
	var cfg daemon.ClientConfig
	data, err := os.ReadFile(file)
	if err != nil {
		return cfg, err
	}
	err = json.Unmarshal(data, &cfg)
	return cfg, err
}

func saveConfig(file string, value daemon.ClientConfig) error {
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".pairing-")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	writeErr := json.NewEncoder(temp).Encode(value)
	if err := errors.Join(writeErr, temp.Close()); err != nil {
		return err
	}
	return os.Rename(temp.Name(), file)
}
