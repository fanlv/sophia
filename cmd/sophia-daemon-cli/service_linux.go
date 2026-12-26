package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const daemonUnit = serviceName + ".service"

type systemdService struct {
	file   string
	unit   string
	legacy bool
}

func installedSystemdService(cfg serviceConfig) (systemdService, error) {
	configDir, err := os.UserConfigDir()
	if err != nil {
		return systemdService{}, err
	}
	userService := systemdService{file: filepath.Join(configDir, "systemd", "user", daemonUnit)}
	userService.unit, err = readUnit(userService.file)
	if err != nil || userService.unit != "" {
		return userService, err
	}
	systemService := systemdService{file: "/etc/systemd/system/" + daemonUnit, legacy: true}
	systemService.unit, err = readUnit(systemService.file)
	if err != nil {
		return systemService, err
	}
	if strings.Contains("\n"+systemService.unit, "\nUser="+cfg.user+"\n") {
		return systemService, nil
	}
	return userService, nil
}

func readUnit(file string) (string, error) {
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return string(data), err
}

func (s systemdService) control(ctx context.Context, args ...string) error {
	if s.legacy {
		return command(ctx, "sudo", append([]string{"systemctl"}, args...)...)
	}
	return command(ctx, "systemctl", append([]string{"--user"}, args...)...)
}

func (s systemdService) stateDir() string {
	for line := range strings.SplitSeq(s.unit, "\n") {
		execLine, found := strings.CutPrefix(line, "ExecStart=")
		if !found {
			continue
		}
		binary, err := strconv.QuotedPrefix(execLine)
		if err != nil {
			return ""
		}
		value, found := strings.CutPrefix(execLine[len(binary):], " --state-dir ")
		if !found {
			return ""
		}
		arg, err := strconv.QuotedPrefix(value)
		if err != nil {
			return ""
		}
		state, err := strconv.Unquote(arg)
		if err != nil {
			return ""
		}
		return strings.NewReplacer("%%", "%", "$$", "$").Replace(state)
	}
	return ""
}

func platformServiceInfo(ctx context.Context, cfg serviceConfig) (serviceInfo, error) {
	s, err := installedSystemdService(cfg)
	if err != nil || s.unit == "" {
		return serviceInfo{}, err
	}
	info := serviceInfo{installed: true, state: s.stateDir()}
	var args []string
	if !s.legacy {
		args = append(args, "--user")
	}
	args = append(args, "show", "--no-pager", "--property=ActiveState,SubState,MainPID,UnitFileState,Restart", daemonUnit)
	output, err := probe(ctx, "systemctl", args...)
	if err != nil {
		return info, err
	}
	properties := make(map[string]string)
	for line := range strings.SplitSeq(output, "\n") {
		if key, value, found := strings.Cut(line, "="); found {
			properties[key] = value
		}
	}
	info.pid, _ = strconv.Atoi(properties["MainPID"])
	switch properties["ActiveState"] {
	case "activating", "reloading":
		info.activity = "starting"
	case "failed":
		info.activity = "failed"
	}
	info.restart = properties["Restart"] != "" && properties["Restart"] != "no"
	if properties["UnitFileState"] == "enabled" {
		info.startup = startupAtBoot
		if !s.legacy {
			linger, err := probe(ctx, "loginctl", "show-user", cfg.user, "--property=Linger", "--value")
			switch {
			case err != nil:
				info.startup = startupUnknown
			case strings.TrimSpace(linger) != "yes":
				info.startup = startupAtLogin
			}
		}
	}
	return info, nil
}

func systemdQuote(value string) string {
	return strconv.Quote(strings.ReplaceAll(value, "%", "%%"))
}

func installSystemdService(ctx context.Context, cfg serviceConfig, s systemdService) error {
	if s.legacy {
		return fmt.Errorf("remove the old system service with sophia-daemon-cli service uninstall before installing the user service")
	}
	if cfg.boot {
		if err := command(ctx, "loginctl", "enable-linger", cfg.user); err != nil {
			if sudoErr := command(ctx, "sudo", "loginctl", "enable-linger", cfg.user); sudoErr != nil {
				return fmt.Errorf("enable startup before sign-in: %w", errors.Join(err, sudoErr))
			}
		}
	}
	execArg := func(arg string) string { return systemdQuote(strings.ReplaceAll(arg, "$", "$$")) }
	contents := fmt.Sprintf(`[Unit]
Description=Sophia execution environment

[Service]
Environment=%s %s
ExecStart=%s --state-dir %s run --service
Restart=always
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
`, systemdQuote("HOME="+cfg.home), systemdQuote("PATH="+cfg.searchPath), execArg(cfg.binary), execArg(cfg.state))
	if err := installServiceFile(s.file, contents); err != nil {
		return err
	}
	if err := s.control(ctx, "daemon-reload"); err != nil {
		return err
	}
	if err := s.control(ctx, "enable", daemonUnit); err != nil {
		return err
	}
	return s.control(ctx, "restart", daemonUnit)
}

func platformService(ctx context.Context, action string, cfg serviceConfig) error {
	s, err := installedSystemdService(cfg)
	if err != nil {
		return err
	}
	if action == "install" {
		return installSystemdService(ctx, cfg, s)
	}
	if s.unit == "" {
		if action == "uninstall" || action == "stop" {
			return nil
		}
		return errors.New(localText("Install the background service first with sophia-daemon-cli service install.",
			"请先执行 sophia-daemon-cli service install 安装后台服务。"))
	}
	switch action {
	case "start", "stop":
		return s.control(ctx, action, daemonUnit)
	case "logs":
		if s.legacy {
			return command(ctx, "journalctl", "--no-pager", "-n", "100", "--unit", daemonUnit)
		}
		return command(ctx, "journalctl", "--user", "--no-pager", "-n", "100", "--user-unit", daemonUnit)
	case "uninstall":
		if err := s.control(ctx, "disable", "--now", daemonUnit); err != nil {
			return err
		}
		if s.legacy {
			if err := command(ctx, "sudo", "rm", "-f", s.file); err != nil {
				return err
			}
		} else if err := removeFile(s.file); err != nil {
			return err
		}
		return s.control(ctx, "daemon-reload")
	}
	return fmt.Errorf("unknown service action %q", action)
}

func openServiceLog(string) error { return nil }
