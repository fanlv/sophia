package acp

import (
	"context"
	"os"
	"os/exec"
	"syscall"

	"github.com/fanlv/sophia/backend/types/consts"
)

// macOS lacks Pdeathsig. The launcher execs the provider in place, with a
// small guard in the same private process group. Only the backend holds the
// write end of fd 3. Even SIGKILL during initialization closes it. The guard
// pins the group ID until cleanup and never holds the provider's stdio open.
// Pass the original argv as positional parameters, never as shell source.
const darwinProviderLauncher = `
export ` + consts.EnvKeyACPGroup + `=$$
(
	trap '' HUP INT TERM
	exec /bin/sh -c '
		IFS= read -r ignored <&3
		kill -TERM -- "-$1"
		/bin/sleep 5
		kill -KILL -- "-$1"
	' sophia-acp-guard "$$"
) </dev/null >/dev/null 2>&1 &
exec "$@" 3<&-
`

func startProviderProcess(ctx context.Context, cmd *exec.Cmd) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if cmd.Err != nil {
		return nil, cmd.Err
	}
	reader, lifetime, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	cmd.ExtraFiles = []*os.File{reader}
	cmd.Args = append([]string{"/bin/sh", "-c", darwinProviderLauncher, "sophia-acp", cmd.Path}, cmd.Args[1:]...)
	cmd.Path = "/bin/sh"
	if err := cmd.Start(); err != nil {
		lifetime.Close()
		return nil, err
	}
	return func() {
		// Wait observed exit of the leader. Retire both the guard and
		// remaining workers before releasing our end of the pipe.
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		lifetime.Close()
	}, nil
}
