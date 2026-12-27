package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

func cmdSSHProxy(args []string) error {
	fs := flag.NewFlagSet("proxy", flag.ContinueOnError)
	environment := fs.String("env", "", "paired execution environment ID")
	fs.Usage = usageFor("ssh", fs, "proxy --env <id>", "Relay raw SSH bytes on standard input and output for OpenSSH ProxyCommand.")
	if err := parseFlagsNoArgs(fs, args); err != nil {
		return err
	}
	id, err := sshEnvironmentID(*environment)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	conn, err := newClient().openSSHRelay(ctx, id)
	if err != nil {
		return err
	}
	defer conn.Close()
	cancelSocket := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer cancelSocket()
	stream := &daemon.Stream{Conn: conn}
	inputError := make(chan error, 1)
	go func() {
		_, err := io.Copy(stream, os.Stdin)
		if err == nil {
			_ = conn.SetWriteDeadline(time.Now().Add(daemon.WriteTimeout))
			err = conn.WriteMessage(websocket.TextMessage, []byte(daemon.SSHInputEOF))
		}
		if err != nil && !errors.Is(err, websocket.ErrCloseSent) {
			inputError <- err
			_ = conn.Close()
		}
	}()
	_, err = io.Copy(os.Stdout, stream)
	select {
	case inputErr := <-inputError:
		return fmt.Errorf("send SSH input to %s: %w", id, inputErr)
	default:
	}
	if err != nil {
		return fmt.Errorf("read SSH output from %s: %w", id, err)
	}
	return nil
}

func (c *client) openSSHRelay(ctx context.Context, id string) (*websocket.Conn, error) {
	body, err := c.do(ctx, http.MethodPost, "/api/v1/terminal/ssh", model.TerminalSSHRequest{EnvironmentID: id})
	if err != nil {
		return nil, err
	}
	ticket, err := decode[model.TerminalPrepareResponse](body)
	if err != nil {
		return nil, err
	}
	if ticket.ID == "" || ticket.EnvironmentID != id {
		return nil, fmt.Errorf("unexpected SSH relay ticket for environment %q", id)
	}
	endpoint, err := url.Parse(c.endpoint("/api/v1/terminal/" + url.PathEscape(ticket.ID)))
	if err != nil {
		return nil, fmt.Errorf("parse SSH relay endpoint: %w", err)
	}
	switch endpoint.Scheme {
	case "https":
		endpoint.Scheme = "wss"
	case "http":
		endpoint.Scheme = "ws"
	default:
		return nil, fmt.Errorf("unsupported SSH relay endpoint scheme %q", endpoint.Scheme)
	}
	dialer := *websocket.DefaultDialer
	dialer.HandshakeTimeout = 12 * time.Second
	if transport, ok := c.http.Transport.(*http.Transport); ok {
		dialer.Proxy = transport.Proxy
		if transport.TLSClientConfig != nil {
			dialer.TLSClientConfig = transport.TLSClientConfig.Clone()
			dialer.TLSClientConfig.NextProtos = []string{"http/1.1"}
		}
	}
	headers := http.Header{}
	headers.Set("Cookie", (&http.Cookie{Name: auth.CookieName, Value: c.sessionCookie}).String())
	conn, response, err := dialer.DialContext(ctx, endpoint.String(), headers)
	if err != nil {
		if response != nil {
			defer response.Body.Close()
			body, _ := io.ReadAll(response.Body)
			return nil, fmt.Errorf("open SSH relay for %s: %s: %s: %w", id, response.Status, body, err)
		}
		return nil, fmt.Errorf("open SSH relay for %s: %w", id, err)
	}
	cancelSocket := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer cancelSocket()
	conn.SetReadLimit(daemon.StreamFrameLimit)
	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var ready model.TerminalStreamMessage
	if err := conn.ReadJSON(&ready); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("wait for SSH relay on %s: %w", id, err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	if ready.Type != "ready" {
		_ = conn.Close()
		return nil, fmt.Errorf("SSH relay for %s returned %q: %s", id, ready.Type, ready.Message)
	}
	return conn, nil
}
