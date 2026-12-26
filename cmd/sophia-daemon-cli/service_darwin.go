package main

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

const launchLabel = "com.sophia.execution-daemon"

type launchConfig struct {
	UserName         string
	RunAtLoad        bool
	Disabled         bool
	KeepAlive        json.RawMessage
	ProgramArguments []string
}

type launchService struct {
	domain string
	file   string
	config *launchConfig
}

func launchServices(cfg serviceConfig) (launchService, launchService) {
	return launchService{
			domain: fmt.Sprintf("gui/%d", os.Getuid()),
			file:   filepath.Join(cfg.home, "Library", "LaunchAgents", launchLabel+".plist"),
		}, launchService{
			domain: "system",
			file:   "/Library/LaunchDaemons/" + launchLabel + ".plist",
		}
}

func (s launchService) target() string { return s.domain + "/" + launchLabel }

func (s launchService) control(ctx context.Context, args ...string) error {
	if s.domain == "system" {
		return command(ctx, "/usr/bin/sudo", append([]string{"/bin/launchctl"}, args...)...)
	}
	return command(ctx, "/bin/launchctl", args...)
}

func (s *launchService) load(ctx context.Context) error {
	if _, err := os.Stat(s.file); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	output, err := probe(ctx, "/usr/bin/plutil", "-convert", "json", "-o", "-", s.file)
	if err != nil {
		return err
	}
	var config launchConfig
	if err := json.Unmarshal([]byte(output), &config); err != nil {
		return fmt.Errorf("read service settings %q: %w", s.file, err)
	}
	s.config = &config
	return nil
}

func (s launchService) stateDir() string {
	if s.config != nil {
		for i, arg := range s.config.ProgramArguments {
			if arg == "--state-dir" && i+1 < len(s.config.ProgramArguments) {
				return s.config.ProgramArguments[i+1]
			}
		}
	}
	return ""
}

func (s launchService) inspect(ctx context.Context) (string, bool, error) {
	output, err := probe(ctx, "/bin/launchctl", "print", s.target())
	if launchJobMissing(err) {
		return "", false, nil
	}
	return output, err == nil, err
}

func launchJobMissing(err error) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && (exit.ExitCode() == 113 ||
		strings.Contains(err.Error(), "Could not find service") || strings.Contains(err.Error(), "Could not find domain"))
}

func installedLaunchService(ctx context.Context, cfg serviceConfig) (launchService, error) {
	login, boot := launchServices(cfg)
	if err := login.load(ctx); err != nil {
		return login, err
	}
	if login.config != nil {
		return login, nil
	}
	if err := boot.load(ctx); err != nil {
		return boot, err
	}
	if boot.config != nil && boot.config.UserName == cfg.user {
		return boot, nil
	}
	return login, nil
}

func platformServiceInfo(ctx context.Context, cfg serviceConfig) (serviceInfo, error) {
	s, err := installedLaunchService(ctx, cfg)
	if err != nil || s.config == nil {
		return serviceInfo{}, err
	}

	info := serviceInfo{installed: true, state: s.stateDir()}
	var keepAlive bool
	var policies map[string]bool
	if err := json.Unmarshal(s.config.KeepAlive, &keepAlive); err != nil {
		_ = json.Unmarshal(s.config.KeepAlive, &policies)
	}
	successful, hasExitPolicy := policies["SuccessfulExit"]
	info.restart = keepAlive || hasExitPolicy && !successful || policies["Crashed"]
	if s.config.RunAtLoad || keepAlive || hasExitPolicy {
		disabled := s.config.Disabled
		output, err := probe(ctx, "/bin/launchctl", "print-disabled", s.domain)
		if err != nil && !launchJobMissing(err) {
			return info, err
		}
		for line := range strings.SplitSeq(output, "\n") {
			key, value, found := strings.Cut(strings.TrimSpace(line), " => ")
			if found && strings.Trim(key, "\"") == launchLabel {
				value = strings.TrimSpace(value)
				disabled = value == "disabled" || value == "true"
				break
			}
		}
		if !disabled {
			info.startup = startupAtLogin
			if s.domain == "system" {
				info.startup = startupAtBoot
			}
		}
	}
	output, _, err := s.inspect(ctx)
	for line := range strings.SplitSeq(output, "\n") {
		key, value, found := strings.Cut(strings.TrimSpace(line), " = ")
		if !found {
			continue
		}
		switch key {
		case "pid":
			info.pid, _ = strconv.Atoi(value)
		case "state":
			if value == "spawn scheduled" || value == "spawning" {
				info.activity = "starting"
			}
		}
	}
	return info, err
}

func plistString(value string) string {
	var escaped strings.Builder
	_ = xml.EscapeText(&escaped, []byte(value))
	return "<string>" + escaped.String() + "</string>"
}

func installLaunchService(ctx context.Context, cfg serviceConfig, current launchService) error {
	target := current
	if cfg.boot && target.domain != "system" {
		_, target = launchServices(cfg)
		if err := target.load(ctx); err != nil {
			return err
		}
		if target.config != nil && target.config.UserName != cfg.user {
			return fmt.Errorf("the macOS boot service at %s belongs to another account", target.file)
		}
	}

	userKey := ""
	if target.domain == "system" {
		userKey = "<key>UserName</key>" + plistString(cfg.user)
	}
	contents := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>%s
%s
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>5</integer>
<key>EnvironmentVariables</key><dict><key>HOME</key>%s<key>PATH</key>%s</dict>
<key>ProgramArguments</key><array>%s<string>--state-dir</string>%s<string>run</string><string>--service</string></array>
</dict></plist>
`, plistString(launchLabel), userKey, plistString(cfg.home), plistString(cfg.searchPath),
		plistString(cfg.binary), plistString(cfg.state))

	if target.domain == "system" {
		temp, err := os.CreateTemp("", "sophia-daemon-*.plist")
		if err != nil {
			return err
		}
		defer os.Remove(temp.Name())
		_, writeErr := temp.WriteString(contents)
		if err := errors.Join(writeErr, temp.Close()); err != nil {
			return err
		}
		if err := command(ctx, "/usr/bin/sudo", "/usr/bin/install", "-m", "0644", "-o", "root", "-g", "wheel", temp.Name(), target.file); err != nil {
			return err
		}
	} else if err := installServiceFile(target.file, contents); err != nil {
		return err
	}

	if target.file != current.file && current.config != nil {
		if err := removeLaunchService(ctx, current); err != nil {
			return err
		}
	}
	if err := stopLaunchService(ctx, target); err != nil {
		return err
	}
	if err := target.control(ctx, "enable", target.target()); err != nil {
		return err
	}
	return target.control(ctx, "bootstrap", target.domain, target.file)
}

func stopLaunchService(ctx context.Context, s launchService) error {
	_, loaded, err := s.inspect(ctx)
	if err != nil || !loaded {
		return err
	}
	return s.control(ctx, "bootout", s.target())
}

func removeLaunchService(ctx context.Context, s launchService) error {
	if err := stopLaunchService(ctx, s); err != nil {
		return err
	}
	if s.domain == "system" {
		return command(ctx, "/usr/bin/sudo", "/bin/rm", "-f", s.file)
	}
	return removeFile(s.file)
}

func platformService(ctx context.Context, action string, cfg serviceConfig) error {
	s, err := installedLaunchService(ctx, cfg)
	if err != nil {
		return err
	}
	if action == "install" {
		return installLaunchService(ctx, cfg, s)
	}
	if action == "logs" {
		if state := s.stateDir(); state != "" {
			cfg.state = state
		}
		return command(ctx, "/usr/bin/tail", "-n", "100", filepath.Join(cfg.state, "daemon.log"))
	}
	if s.config == nil {
		if action == "stop" || action == "uninstall" {
			return nil
		}
		return errors.New(localText("Install the background service first with sophia-daemon-cli service install.",
			"请先执行 sophia-daemon-cli service install 安装后台服务。"))
	}
	switch action {
	case "start":
		_, loaded, err := s.inspect(ctx)
		if err != nil {
			return err
		}
		if loaded {
			return s.control(ctx, "kickstart", s.target())
		}
		if err := s.control(ctx, "enable", s.target()); err != nil {
			return err
		}
		return s.control(ctx, "bootstrap", s.domain, s.file)
	case "stop":
		return stopLaunchService(ctx, s)
	case "uninstall":
		return removeLaunchService(ctx, s)
	}
	return fmt.Errorf("unknown service action %q", action)
}

func openServiceLog(state string) error {
	file, err := os.OpenFile(filepath.Join(state, "daemon.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	return errors.Join(unix.Dup2(int(file.Fd()), 1), unix.Dup2(int(file.Fd()), 2))
}
