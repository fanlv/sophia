//go:build !windows && !darwin

package acp

import (
	"context"
	"os/exec"
	"syscall"
)

func CleanupOrphanedConns() { cleanupProcfsOrphans() }

func startProviderProcess(ctx context.Context, cmd *exec.Cmd) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	// A launcher may exit first, leaving workers in its dedicated group.
	return func() { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }, nil
}
