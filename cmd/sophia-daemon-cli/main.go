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
  run                   Accept Sophia tasks in this terminal until Ctrl+C.
  service <action>      Manage the background service. See service --help.
  status                Show the saved pairing and host details as JSON.
  update                Check for and install the latest official release now.
  uninstall             Unpair, stop and remove this daemon and its local files.
  version               Print the daemon version.

For daily use, pair and then run service install. If the daemon is already
running, run reports that and exits. Release builds also check for updates
automatically while running. See pair --help for unattended enrollment
and uninstall --help for offline removal.
`

const helpChinese = `用法：sophia-daemon-cli [--state-dir DIR] <命令>

  pair --server URL     用一次性配对码连接 Sophia。
  run                   在当前终端接收 Sophia 任务，按 Ctrl+C 停止。
  service <操作>        管理后台服务，详见 service --help。
  status                以 JSON 查看已保存的配对和本机信息。
  update                立即检查并安装最新官方版本。
  uninstall             取消配对，停止并移除服务和本机安装文件。
  version               显示当前版本。

日常使用时，配对后执行 service install 即可。已运行时再次执行 run
只会提示当前状态。发行版在运行期间会自动检查更新。离线卸载见 uninstall --help。
`

func localText(english, chinese string) string {
	for _, name := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if locale := os.Getenv(name); locale != "" {
			if strings.HasPrefix(strings.ToLower(locale), "zh") {
				return chinese
			}
			break
		}
	}
	return english
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	root := flag.NewFlagSet("sophia-daemon-cli", flag.ContinueOnError)
	stateDir := root.String("state-dir", "", "directory for pairing state")
	root.Usage = func() { fmt.Fprint(root.Output(), localText(help, helpChinese)) }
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
	explicitState := *stateDir != ""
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
	switch root.Arg(0) {
	case "pair":
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		lock, err := lockDirectory(dir)
		if err != nil {
			return err
		}
		defer lock.Close()
		configFile := filepath.Join(dir, pairingFile)
		config, err := loadConfig(configFile)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return pair(ctx, root.Args()[1:], configFile, config)
	case "run":
		return foreground(ctx, root.Args()[1:], dir)
	case "status":
		config, err := loadConfig(filepath.Join(dir, pairingFile))
		if err != nil {
			return pairingError(err)
		}
		return json.NewEncoder(os.Stdout).Encode(struct {
			Environment string       `json:"environmentId"`
			Server      string       `json:"server"`
			Host        daemon.Hello `json:"host"`
		}{config.EnvironmentID, config.Server, daemon.HostInfo(version)})
	case "service":
		return service(ctx, root.Args()[1:], dir)
	case "update":
		return update(ctx, root.Args()[1:])
	case "uninstall":
		return uninstall(ctx, root.Args()[1:], dir, explicitState)
	default:
		return fmt.Errorf("unknown command %q", root.Arg(0))
	}
}

const pairingFile = "pairing.json"

func pairingError(err error) error {
	if errors.Is(err, os.ErrNotExist) {
		return errors.New(localText("Pair this daemon first with sophia-daemon-cli pair --server URL.", "请先用 sophia-daemon-cli pair --server URL 配对。"))
	}
	return fmt.Errorf("load daemon pairing: %w", err)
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
