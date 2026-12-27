package main

import "golang.org/x/sys/windows"

func formatSSHProxyCommand(binary string, args []string) string {
	return windows.ComposeCommandLine(append([]string{binary}, args...))
}
