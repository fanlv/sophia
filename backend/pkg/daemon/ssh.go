package daemon

import (
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/consts"
	"github.com/gorilla/websocket"
)

func configuredSSHPort() (uint16, error) {
	value := strings.TrimSpace(consts.GetEnv(consts.EnvKeyDaemonSSHPort))
	if value == "" {
		return 22, nil
	}
	port, err := strconv.ParseUint(value, 10, 16)
	if err != nil {
		return 0, fmt.Errorf("%s must be a port from 1 to 65535 or 0 to disable SSH relay: %w", consts.EnvKeyDaemonSSHPort, err)
	}
	return uint16(port), nil
}

func (r Runner) serveSSH(ctx context.Context, conn *websocket.Conn) error {
	if r.sshPort == 0 {
		return WriteReply(conn, nil, fmt.Errorf("SSH relay is disabled on this daemon"))
	}
	// The paired user chooses an environment. The daemon chooses the address.
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(int(r.sshPort)))
	target, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp4", address)
	if err != nil {
		return WriteReply(conn, nil, fmt.Errorf("connect to local SSH server at %s: %w", address, err))
	}
	defer target.Close()
	if err := WriteReply(conn, nil, nil); err != nil {
		return err
	}

	conn.SetReadLimit(StreamFrameLimit)
	_ = conn.SetReadDeadline(time.Now().Add(3 * Heartbeat))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(3 * Heartbeat))
	})
	stream := &Stream{Conn: conn}
	inputDone := make(chan error, 1)
	go func() { inputDone <- readSSHInput(conn, target.(*net.TCPConn)) }()
	outputDone := make(chan error, 1)
	go func() {
		_, err := io.Copy(stream, target)
		outputDone <- err
	}()

	heartbeat := time.NewTicker(Heartbeat)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-inputDone:
			return err
		case err := <-outputDone:
			if err != nil {
				return err
			}
			return stream.Finish()
		case <-heartbeat.C:
			if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(WriteTimeout)); err != nil {
				return err
			}
		}
	}
}

func readSSHInput(conn *websocket.Conn, target *net.TCPConn) error {
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		switch {
		case kind == websocket.BinaryMessage:
			_ = target.SetWriteDeadline(time.Now().Add(WriteTimeout))
			if _, err := target.Write(data); err != nil {
				return err
			}
		case kind == websocket.TextMessage && string(data) == SSHInputEOF:
			if err := target.CloseWrite(); err != nil {
				return err
			}
		default:
			return fmt.Errorf("invalid SSH relay frame")
		}
	}
}
