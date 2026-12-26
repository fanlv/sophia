package daemon

import (
	"context"
	"errors"
	"time"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/gorilla/websocket"
)

func (c Client) serveProvider(ctx context.Context, cfg ClientConfig, worker Runner, req Request, conn *websocket.Conn) error {
	dir, err := worker.executionDirectory(req)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	definition, err := worker.providerRuntime(req)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	ctx, release, err := acp.TrackRuntimeOperation(ctx, definition.EnvKey)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer release()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	relay := NewResumableStream(cancel)
	defer relay.Close()
	stop := context.AfterFunc(ctx, func() { _ = relay.Close() })
	defer stop()
	ready := func(err error) error {
		if sendErr := WriteReply(conn, nil, err); sendErr != nil {
			return sendErr
		}
		if err != nil {
			return err
		}
		relay.Attach(conn)
		go c.reconnectProvider(ctx, cfg, req.ID, relay)
		return nil
	}
	return acp.RelayProviderProcess(ctx, definition, dir, req.Query == "headless", relay, ready)
}

func (c Client) reconnectProvider(ctx context.Context, cfg ClientConfig, requestID string, relay *ResumableStream) {
	for relay.WaitDisconnected(ctx) == nil {
		attempt, cancel := context.WithTimeout(ctx, 6*time.Second)
		base, err := c.resolve(attempt, &cfg, nil)
		if err == nil {
			err = c.checkInstallation(attempt, base, cfg.Installation)
		}
		var socket *websocket.Conn
		if err == nil {
			socket, err = c.dial(attempt, base, cfg, "streams/"+requestID)
		}
		cancel()
		if err == nil {
			if relay.Attach(socket) {
				continue
			}
			_ = socket.Close()
			return
		}
		if errors.Is(err, errPairingRejected) {
			_ = relay.Close()
			return
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return
		}
	}
}
