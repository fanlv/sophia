package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/pkg/shellhook"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

type ShellInput struct {
	Script    string
	Env       []string
	ProxyMode model.ProxyMode   `json:"proxyMode,omitempty"`
	ProxyEnv  map[string]string `json:"-"`
}

type ShellResult struct {
	Stdout     string
	Stderr     string
	Control    string
	StartedAt  int64
	FinishedAt int64
	Error      string
}

type shellOutput struct {
	bytes.Buffer
	maximum int
}

func (o *shellOutput) Write(p []byte) (int, error) {
	size := len(p)
	if o.maximum > 0 {
		remaining := o.maximum - o.Len()
		if remaining <= 0 {
			return size, nil
		}
		p = p[:min(remaining, size)]
	}
	_, err := o.Buffer.Write(p)
	return size, err
}

// RunShell executes the same workflow script on either host.
func RunShell(ctx context.Context, workdir, tempDir string, input ShellInput, limit int) (ShellResult, error) {
	if err := os.MkdirAll(tempDir, 0700); err != nil {
		return ShellResult{}, err
	}
	temp, err := os.MkdirTemp(tempDir, ".sophia-shell-")
	if err != nil {
		return ShellResult{}, err
	}
	defer os.RemoveAll(temp)
	scriptPath := filepath.Join(temp, "script")
	controlPath := filepath.Join(temp, "control")
	if err := os.WriteFile(scriptPath, []byte(input.Script), 0600); err != nil {
		return ShellResult{}, err
	}
	if err := os.WriteFile(controlPath, nil, 0600); err != nil {
		return ShellResult{}, err
	}
	cmd := exec.CommandContext(ctx, "bash", scriptPath)
	executil.ConfigureProcessTreeCancellation(cmd)
	cmd.Dir = workdir
	cmd.Env = append(os.Environ(), input.Env...)
	if input.ProxyEnv != nil {
		cmd.Env = executil.WithProxyEnvironment(cmd.Env, input.ProxyEnv)
	}
	cmd.Env = append(cmd.Env, "SOPHIA_CONTROL="+controlPath, "QUARTET_CONTROL="+controlPath)
	cmd.WaitDelay = 3 * time.Second
	var stdout, stderr shellOutput
	stdout.maximum, stderr.maximum = limit, limit
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	result := ShellResult{StartedAt: time.Now().UnixMilli()}
	runErr := cmd.Run()
	result.FinishedAt = time.Now().UnixMilli()
	result.Stdout, result.Stderr = stdout.String(), stderr.String()
	result.Control, err = readControl(controlPath, limit)
	if err != nil {
		return result, fmt.Errorf("read shell control file: %w", err)
	}
	if runErr != nil {
		result.Error = runErr.Error()
	}
	return result, nil
}

func readControl(path string, limit int) (string, error) {
	if limit <= 0 {
		data, err := os.ReadFile(path)
		return string(data), err
	}
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if len(data) > limit {
		return "", errors.New("shell control file is too large")
	}
	return string(data), err
}

func (r Runner) businessEnvironment() []string {
	env := make([]string, 0, len(r.businessEnv))
	for key, value := range r.businessEnv {
		env = append(env, key+"="+value)
	}
	return env
}

func (r Runner) runScript(ctx context.Context, req Request, conn *websocket.Conn) error {
	w, err := r.requestWorkspace(req)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer w.root.Close()
	dir, err := w.directory()
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	tempDir := filepath.Join(r.StateDir, "shell")
	if err := os.MkdirAll(tempDir, 0700); err != nil {
		return WriteReply(conn, nil, err)
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	switch req.Operation {
	case OpShell, OpShellWithProxy:
		var input ShellInput
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return WriteReply(conn, nil, err)
		}
		if input.ProxyEnv, err = r.scriptProxyEnv(model.ProxyShell, input.ProxyMode); err != nil {
			return WriteReply(conn, nil, err)
		}
		if err := startCommand(conn, cancel); err != nil {
			return err
		}
		const outputLimit = 96 << 10
		input.Env = append(input.Env, r.businessEnvironment()...)
		value, err := RunShell(ctx, dir, tempDir, input, outputLimit)
		return WriteReply(conn, value, err)
	case OpHook, OpHookWithProxy:
		var input shellhook.Request
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return WriteReply(conn, nil, err)
		}
		if input.ProxyEnv, err = r.scriptProxyEnv(model.ProxyHook, input.ProxyMode); err != nil {
			return WriteReply(conn, nil, err)
		}
		if err := startCommand(conn, cancel); err != nil {
			return err
		}
		input.Workdir = dir
		if input.Context == nil {
			input.Context = make(map[string]string)
		}
		maps.Copy(input.Context, r.businessEnv)
		var value shellhook.Outcome
		input.Emit = func(out shellhook.Outcome) { value = out }
		shellhook.RunIn(ctx, input, tempDir)
		return WriteReply(conn, value, nil)
	default:
		return WriteReply(conn, nil, fmt.Errorf("unknown script operation %q", req.Operation))
	}
}

func (r Runner) scriptProxyEnv(purpose model.ProxyPurpose, mode model.ProxyMode) (map[string]string, error) {
	if r.providersState != nil && r.providersState.proxy != nil {
		return r.providersState.proxy.ScriptEnv(purpose, mode)
	}
	if mode == "" || mode == model.ProxyInherit {
		return nil, nil
	}
	return nil, fmt.Errorf("script proxy routing is unavailable")
}

func startCommand(conn *websocket.Conn, cancel context.CancelFunc) error {
	if err := WriteReply(conn, nil, nil); err != nil {
		return err
	}
	go func() {
		_, _, _ = conn.ReadMessage()
		cancel()
	}()
	return nil
}
