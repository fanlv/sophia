package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/executil"
)

const serviceName = "sophia-daemon"

const serviceHelp = `Usage: sophia-daemon-cli service <action>

  install [--boot]      Set up and start the background service.
  start                 Start the installed service now.
  stop                  Stop it until the next start, login, or boot.
  status                Show service status and CLI versions.
  logs                  Show its recent activity.
  uninstall             Stop and remove the service, keeping the pairing.

Use install --boot to start before you log in. Your system may ask for
administrator approval. Use the top-level uninstall to remove the daemon.
`

const serviceHelpChinese = `用法：sophia-daemon-cli service <操作>

  install [--boot]      安装并启动后台服务。
  start                 立即启动已安装的服务。
  stop                  暂停服务，到手动启动或下次登录、开机时恢复。
  status                查看服务状态和 CLI 版本。
  logs                  查看最近的日志。
  uninstall             停止并移除后台服务，保留配对。

需要无人登录也能开机启动时，使用 install --boot。系统可能要求管理员授权。
完整卸载请使用顶层 uninstall 命令。
`

type serviceConfig struct {
	user       string
	home       string
	binary     string
	state      string
	searchPath string
	boot       bool
}

type startupMode int

const (
	startupOff startupMode = iota
	startupAtLogin
	startupAtBoot
	startupUnknown
)

type serviceInfo struct {
	installed bool
	state     string
	pid       int
	activity  string
	startup   startupMode
	restart   bool
}

func serviceSettings(state string) (serviceConfig, error) {
	current, err := user.Current()
	if err != nil {
		return serviceConfig{}, err
	}
	return serviceConfig{user: current.Username, home: current.HomeDir, state: state, searchPath: os.Getenv("PATH")}, nil
}

func executablePath() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(path)
}

func service(ctx context.Context, args []string, state string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Print(localText(serviceHelp, serviceHelpChinese))
		return nil
	}
	action := args[0]
	flags := flag.NewFlagSet("service "+action, flag.ContinueOnError)
	var boot bool
	switch action {
	case "install":
		flags.BoolVar(&boot, "boot", false, localText("start at boot before login", "开机时启动，无需登录"))
	case "start", "stop", "status", "logs", "uninstall":
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
	flags.Usage = func() { fmt.Fprint(flags.Output(), localText(serviceHelp, serviceHelpChinese)) }
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected arguments for service %s", action)
	}
	cfg, err := serviceSettings(state)
	if err != nil {
		return err
	}
	switch action {
	case "status":
		info, err := platformServiceInfo(ctx, cfg)
		if err != nil {
			return err
		}
		return printServiceStatus(cfg, info)
	case "install":
		lock, err := lockDirectory(state)
		if err != nil {
			return pairingError(err)
		}
		defer lock.Close()
		if _, err := loadConfig(filepath.Join(state, pairingFile)); err != nil {
			return pairingError(err)
		}
		cfg.binary, err = executablePath()
		if err != nil {
			return err
		}
		cfg.boot = boot
	}
	if err := platformService(ctx, action, cfg); err != nil {
		return err
	}
	switch action {
	case "install":
		fmt.Println(localText("Background service installed. Check it with sophia-daemon-cli service status.",
			"后台服务已安装。用 sophia-daemon-cli service status 查看状态。"))
	case "start":
		fmt.Println(localText("Background start requested.", "已请求启动后台服务。"))
	case "stop":
		fmt.Println(localText("Background service stopped.", "后台服务已停止。"))
	case "uninstall":
		fmt.Println(localText("Background service removed. Your pairing is still saved.", "后台服务已移除，配对仍然保留。"))
	}
	return nil
}

func printServiceStatus(cfg serviceConfig, info serviceInfo) error {
	state := cfg.state
	if info.state != "" {
		state = info.state
	}
	locked, loaded, err := daemonRunStatus(state, info.pid)
	if err != nil {
		return err
	}
	status := localText("Background service is stopped", "后台服务已停止")
	switch {
	case info.pid > 0:
		status = localText("Running in the background", "后台运行中")
	case locked:
		status = localText("Running in a terminal", "在终端中运行")
	case !info.installed:
		status = localText("Background service is not installed", "后台服务未安装")
	case info.activity == "starting":
		status = localText("Background service is starting", "后台服务正在启动")
	case info.activity == "failed":
		status = localText("Background service failed to start. See service logs.", "后台服务启动失败，请用 service logs 查看原因")
	}
	fmt.Printf("%s  %s\n", localText("Daemon", "运行状态"), status)
	fmt.Printf("%s  %s\n", localText("CLI version", "CLI 版本"), version)
	if locked || info.pid > 0 {
		if loaded == "" {
			loaded = localText("Unavailable", "未上报")
		}
		fmt.Printf("%s  %s\n", localText("Running version", "运行版本"), loaded)
	}
	startup := localText("Off", "未开启")
	switch info.startup {
	case startupAtLogin:
		startup = localText("Enabled after you sign in", "已开启，登录后启动")
	case startupAtBoot:
		startup = localText("Enabled at boot, even before sign-in", "已开启，开机即启动，无需登录")
	case startupUnknown:
		startup = localText("Could not check", "暂时无法确认")
	}
	fmt.Printf("%s  %s\n", localText("Automatic startup", "自动启动"), startup)
	restart := localText("Off", "未开启")
	if info.restart {
		restart = localText("On while running as a service", "已开启，后台服务异常退出后会重启")
	}
	fmt.Printf("%s  %s\n", localText("Restart after unexpected exit", "异常退出后自动重启"), restart)
	if !info.installed {
		fmt.Println(localText("After pairing, set up the background service with sophia-daemon-cli service install.",
			"配对后可用 sophia-daemon-cli service install 设置后台运行。"))
	} else if info.state != "" && !sameState(info.state, cfg.state) {
		fmt.Printf(localText("The service uses the state directory %s.\n", "后台服务使用的状态目录为 %s。\n"), info.state)
	}
	return nil
}

func sameState(left, right string) bool {
	if filepath.Clean(left) == filepath.Clean(right) {
		return true
	}
	a, err := os.Stat(left)
	if err != nil {
		return false
	}
	b, err := os.Stat(right)
	return err == nil && os.SameFile(a, b)
}

func command(ctx context.Context, name string, args ...string) error {
	cmd := executil.CommandContext(ctx, name, args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return nil
}

func probe(ctx context.Context, name string, args ...string) (string, error) {
	cmd := executil.CommandContext(ctx, name, args...)
	cmd.Env = append(cmd.Environ(), "LC_ALL=C")
	output, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			err = fmt.Errorf("%w: %s", err, strings.TrimSpace(string(exit.Stderr)))
		}
		return string(output), fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return string(output), nil
}

func installServiceFile(destination, contents string) error {
	dir := filepath.Dir(destination)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".sophia-daemon-service-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(contents)
	if err := errors.Join(writeErr, file.Chmod(0644), file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), destination)
}

func removeFile(path string) error {
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
