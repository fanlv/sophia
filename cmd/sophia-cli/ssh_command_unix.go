//go:build !windows

package main

import "github.com/fanlv/sophia/backend/pkg/executil"

func formatSSHProxyCommand(binary string, args []string) string {
	return executil.ShellCommand(binary, args, nil)
}
