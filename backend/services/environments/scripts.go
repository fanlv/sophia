package environments

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/shellhook"
	"github.com/fanlv/sophia/backend/types/model"
)

func (s *Service) RunShell(ctx context.Context, id, workdir string, input daemon.ShellInput) (daemon.ShellResult, error) {
	var result daemon.ShellResult
	err := s.runScript(ctx, id, workdir, daemon.OpShell, input, &result)
	return result, err
}

func (s *Service) RunHook(ctx context.Context, id string, request shellhook.Request) {
	ctx, cancel := context.WithTimeout(ctx, shellhook.Timeout+2*daemon.WriteTimeout)
	defer cancel()
	var result shellhook.Outcome
	if err := s.runScript(ctx, id, request.Workdir, daemon.OpHook, request, &result); err != nil {
		result = shellhook.Outcome{ExitCode: -1, Message: err.Error(), Failed: true}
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
