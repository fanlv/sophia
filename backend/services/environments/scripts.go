package environments

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/shellhook"
	"github.com/fanlv/sophia/backend/types/model"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

func (s *Service) SetScriptProxyRouting(route func(model.ProxyPurpose, model.ProxyMode) (map[string]string, error)) {
	s.scriptProxyEnv = route
}

func (s *Service) RunShell(ctx context.Context, id, workdir string, input daemon.ShellInput) (daemon.ShellResult, error) {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		var err error
		if s.scriptProxyEnv != nil {
			input.ProxyEnv, err = s.scriptProxyEnv(model.ProxyShell, input.ProxyMode)
			if err != nil {
				return daemon.ShellResult{}, err
			}
		}
		temp, err := typepath.ShellTempDir()
		if err != nil {
			temp = os.TempDir()
		}
		return daemon.RunShell(ctx, workdir, temp, input, 0)
	}
	var result daemon.ShellResult
	operation := daemon.OpShell
	if input.ProxyMode != "" && input.ProxyMode != model.ProxyInherit {
		operation = daemon.OpShellWithProxy
	}
	err := s.runScript(ctx, id, workdir, operation, input, &result)
	return result, err
}

func (s *Service) RunHook(ctx context.Context, id string, request shellhook.Request) {
	if strings.TrimSpace(request.Script) == "" {
		return
	}
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		if s.scriptProxyEnv != nil {
			env, err := s.scriptProxyEnv(model.ProxyHook, request.ProxyMode)
			if err != nil {
				shellhook.ReportFailure(ctx, request, err)
				return
			}
			request.ProxyEnv = env
		}
		shellhook.Run(ctx, request)
		return
	}
	ctx, cancel := context.WithTimeout(ctx, shellhook.Timeout+2*daemon.WriteTimeout)
	defer cancel()
	var result shellhook.Outcome
	operation := daemon.OpHook
	if request.ProxyMode != "" && request.ProxyMode != model.ProxyInherit {
		operation = daemon.OpHookWithProxy
	}
	if err := s.runScript(ctx, id, request.Workdir, operation, request, &result); err != nil {
		shellhook.ReportFailure(ctx, request, err)
		return
	}
	if request.Emit != nil {
		request.Emit(result)
	}
}

func (s *Service) runScript(ctx context.Context, id, workdir, operation string, input, result any) error {
	data, err := json.Marshal(input)
	if err != nil {
		return err
	}
	return s.RunCommand(ctx, id, daemon.Request{Operation: operation, Path: workdir, Data: data}, result)
}

func (s *Service) RunCommand(ctx context.Context, id string, request daemon.Request, result any) error {
	stream, err := s.Open(ctx, id, request, nil)
	if err != nil {
		return err
	}
	defer stream.Close()
	stop := context.AfterFunc(ctx, func() { _ = stream.Close() })
	defer stop()
	var reply daemon.Reply
	if err := stream.Conn.ReadJSON(&reply); err != nil {
		return fmt.Errorf("%w: %s on %s: %v", model.ErrExecutionUnconfirmed, request.Operation, id, err)
	}
	if err := reply.Err(); err != nil {
		return err
	}
	return json.Unmarshal(reply.Data, result)
}
