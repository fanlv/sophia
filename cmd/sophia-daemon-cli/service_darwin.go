package main

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func plistString(value string) string {
	var escaped strings.Builder
	_ = xml.EscapeText(&escaped, []byte(value))
	return "<string>" + escaped.String() + "</string>"
}

func platformService(ctx context.Context, action string, cfg serviceConfig) error {
	const label = "com.sophia.execution-daemon"
	const target = "system/" + label
	const destination = "/Library/LaunchDaemons/" + label + ".plist"
	launchctl := func(args ...string) error { return command(ctx, "sudo", append([]string{"launchctl"}, args...)...) }
	log := filepath.Join(cfg.state, "daemon.log")
	switch action {
	case "install":
		logfile, err := os.OpenFile(log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			return err
		}
		if err := logfile.Close(); err != nil {
			return err
		}
		contents := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>%s
<key>UserName</key>%s
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>5</integer>
<key>EnvironmentVariables</key><dict><key>HOME</key>%s<key>PATH</key>%s</dict>
<key>ProgramArguments</key><array>%s<string>--state-dir</string>%s<string>run</string></array>
<key>StandardOutPath</key>%s
<key>StandardErrorPath</key>%s
</dict></plist>
`, plistString(label), plistString(cfg.user), plistString(cfg.home), plistString(cfg.searchPath),
			plistString(cfg.binary), plistString(cfg.state), plistString(log), plistString(log))
		if _, err := os.Stat(destination); err == nil {
			_ = launchctl("bootout", target)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err := installServiceFile(ctx, destination, contents); err != nil {
			return err
		}
		if err := launchctl("enable", target); err != nil {
			return err
		}
		return launchctl("bootstrap", "system", destination)
	case "start":
		return launchctl("kickstart", target)
	case "stop":
		return launchctl("kill", "SIGTERM", target)
	case "status":
		return launchctl("print", target)
	case "logs":
		return command(ctx, "tail", "-n", "100", log)
	case "uninstall":
		if err := launchctl("bootout", target); err != nil {
			return err
		}
		return command(ctx, "sudo", "rm", "-f", destination)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}
