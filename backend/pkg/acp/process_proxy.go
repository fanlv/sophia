package acp

import (
	"context"
	"io"
)

type ProcessDialer func(context.Context, RuntimeDefinition, string, bool) (io.ReadWriteCloser, error)

type processDialerKey struct{}

type processTarget struct {
	environment string
	dial        ProcessDialer
}

// WithProcessDialer keeps ACP orchestration and conversation history in Sophia
// while the provider subprocess and its native session files live on a worker.
func WithProcessDialer(ctx context.Context, environment string, dial ProcessDialer) context.Context {
	return context.WithValue(ctx, processDialerKey{}, processTarget{environment: environment, dial: dial})
}

// ProcessEnvironment identifies where the ACP subprocess will run.
func ProcessEnvironment(ctx context.Context) string {
	target, _ := ctx.Value(processDialerKey{}).(processTarget)
	return target.environment
}

func RelayProviderProcess(ctx context.Context, def RuntimeDefinition, workdir string, headless bool, stream io.ReadWriteCloser, ready func(error) error) error {
	conn, input, output, err := startProcess(ctx, def, workdir, connOptions{noBrowser: headless})
	if err != nil {
		return ready(err)
	}
	defer conn.Close()
	defer input.Close()
	defer output.Close()
	if err := ready(nil); err != nil {
		return err
	}

	done := make(chan error, 2)
	go func() {
		_, err := io.Copy(input, stream)
		_ = input.Close()
		done <- err
	}()
	go func() {
		_, err := io.Copy(stream, output)
		done <- err
	}()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case err := <-done:
		return err
	}
}
