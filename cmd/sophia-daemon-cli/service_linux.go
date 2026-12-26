package main

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

func systemdQuote(value string) string {
	return strconv.Quote(strings.ReplaceAll(value, "%", "%%"))
}

func platformService(ctx context.Context, action string, cfg serviceConfig) error {
	unit := serviceName + ".service"
	destination := "/etc/systemd/system/" + unit
	systemctl := func(args ...string) error { return command(ctx, "sudo", append([]string{"systemctl"}, args...)...) }
	switch action {
	case "install":
		if strings.ContainsAny(cfg.user, "\n\r\t =") {
			return fmt.Errorf("invalid systemd user %q", cfg.user)
		}
		execArg := func(arg string) string { return systemdQuote(strings.ReplaceAll(arg, "$", "$$")) }
		contents := fmt.Sprintf(`[Unit]
Description=Sophia execution environment
Wants=network-online.target
After=network-online.target

[Service]
User=%s
Environment=%s %s
ExecStart=%s --state-dir %s run
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
`, cfg.user, systemdQuote("HOME="+cfg.home), systemdQuote("PATH="+cfg.searchPath),
			execArg(cfg.binary), execArg(cfg.state))
		if err := installServiceFile(ctx, destination, contents); err != nil {
			return err
		}
		if err := systemctl("daemon-reload"); err != nil {
			return err
		}
		return systemctl("enable", "--now", unit)
	case "start", "stop":
		return systemctl(action, unit)
	case "status":
		return command(ctx, "systemctl", "status", "--no-pager", unit)
	case "logs":
		return command(ctx, "journalctl", "--no-pager", "-n", "100", "-u", unit)
	case "uninstall":
		if err := systemctl("disable", "--now", unit); err != nil {
			return err
		}
		if err := command(ctx, "sudo", "rm", "-f", destination); err != nil {
			return err
		}
		return systemctl("daemon-reload")
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}
