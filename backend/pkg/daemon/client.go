package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/gorilla/websocket"
	"golang.org/x/sync/semaphore"
)

type ClientConfig struct {
	Server string `json:"server"`
	Pairing
}

type Client struct {
	HTTP      *http.Client
	WebSocket *websocket.Dialer
	Restart   <-chan struct{} // Requests a restart once there are no active streams.
}

func (c Client) httpClient() *http.Client {
	if c.HTTP != nil {
		copy := *c.HTTP
		copy.Jar = nil
		return &copy
	}
	return &http.Client{Timeout: 15 * time.Second}
}

func validEndpoint(u *url.URL) bool {
	return u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == ""
}

func (c Client) resolve(ctx context.Context, server string) (*url.URL, error) {
	entry, err := url.Parse(strings.TrimSpace(server))
	if err != nil || !validEndpoint(entry) || entry.RawQuery != "" {
		return nil, fmt.Errorf("Sophia entry address must be an HTTPS URL without credentials, query or fragment")
	}
	client := c.httpClient()
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) >= 6 || !validEndpoint(next.URL) {
			return fmt.Errorf("invalid or excessive Sophia address redirects")
		}
		// Only the configured entry can redirect to a different HTTPS origin.
		if len(via) > 1 {
			previous := via[len(via)-1].URL
			if !strings.EqualFold(strings.TrimSuffix(previous.Host, ":443"), strings.TrimSuffix(next.URL.Host, ":443")) {
				return fmt.Errorf("Sophia address redirected from %q to %q after the first redirect", previous.Host, next.URL.Host)
			}
		}
		return nil
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, entry.String(), nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Cache-Control", "no-cache, no-store")
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("discover Sophia address: %w", err)
	}
	_ = response.Body.Close()
	base := *response.Request.URL
	base.RawQuery, base.Fragment, base.RawFragment = "", "", ""
	return &base, nil
}

func (c Client) jsonRequest(ctx context.Context, base *url.URL, method, route string, input, output any) error {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
	}
	request, err := http.NewRequestWithContext(ctx, method, base.JoinPath(APIPath, route).String(), body)
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Cache-Control", "no-cache, no-store")
	client := c.httpClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(response.Body, 16<<10))
		return fmt.Errorf("Sophia %s returned %s: %s", route, response.Status, strings.TrimSpace(string(raw)))
	}
	return json.NewDecoder(io.LimitReader(response.Body, 32<<10)).Decode(output)
}

func (c Client) checkInstallation(ctx context.Context, base *url.URL, expected string) error {
	var info struct {
		Installation string `json:"installation"`
	}
	if err := c.jsonRequest(ctx, base, http.MethodGet, "identity", nil, &info); err != nil {
		return err
	}
	if info.Installation == "" || expected != "" && info.Installation != expected {
		return fmt.Errorf("Sophia installation at %s does not match the paired service", base)
	}
	return nil
}

// ResolvePairedEndpoint probes the entry without credentials and verifies the
// installation before business clients send their own authenticated requests.
func (c Client) ResolvePairedEndpoint(ctx context.Context, cfg ClientConfig) (*url.URL, error) {
	if cfg.Installation == "" {
		return nil, fmt.Errorf("missing paired Sophia installation ID")
	}
	base, err := c.resolve(ctx, cfg.Server)
	if err != nil {
		return nil, err
	}
	if err := c.checkInstallation(ctx, base, cfg.Installation); err != nil {
		return nil, err
	}
	return base, nil
}

func (c Client) Pair(ctx context.Context, cfg *ClientConfig, code string, host Hello) error {
	base, err := c.resolve(ctx, cfg.Server)
	if err != nil {
		return err
	}
	if err := c.checkInstallation(ctx, base, cfg.Installation); err != nil {
		return err
	}
	var result Pairing
	if err := c.jsonRequest(ctx, base, http.MethodPost, "pair", PairRequest{Code: code, Host: host}, &result); err != nil {
		return err
	}
	if result.EnvironmentID == "" || result.Installation == "" || result.Credential == "" {
		return errors.New("Sophia returned incomplete pairing credentials")
	}
	if err := c.checkInstallation(ctx, base, result.Installation); err != nil {
		return err
	}
	cfg.Pairing = result
	return nil
}

func (c Client) Unpair(ctx context.Context, cfg ClientConfig) error {
	if cfg.EnvironmentID == "" || cfg.Credential == "" {
		return errors.New("missing Sophia daemon pairing credentials")
	}
	base, err := c.ResolvePairedEndpoint(ctx, cfg)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base.JoinPath(APIPath, "unpair").String(), nil)
	if err != nil {
		return err
	}
	request.Header.Set(EnvironmentHeader, cfg.EnvironmentID)
	request.Header.Set("Authorization", "Bearer "+cfg.Credential)
	client := c.httpClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 16<<10))
	if response.StatusCode == http.StatusUnauthorized {
		// A retry can present a credential that the daemon endpoint has already revoked.
		var result struct {
			Message string `json:"msg"`
		}
		if json.Unmarshal(raw, &result) == nil && result.Message == InvalidPairingMessage {
			return nil
		}
	}
	return fmt.Errorf("Sophia unpair returned %s: %s", response.Status, strings.TrimSpace(string(raw)))
}

const InvalidPairingMessage = "invalid or revoked daemon credentials"

func (c Client) dial(ctx context.Context, base *url.URL, cfg ClientConfig, route string) (*websocket.Conn, error) {
	endpoint := base.JoinPath(APIPath, route)
	endpoint.Scheme = "wss"
	headers := http.Header{}
	headers.Set(EnvironmentHeader, cfg.EnvironmentID)
	headers.Set("Authorization", "Bearer "+cfg.Credential)
	dialer := c.WebSocket
	if dialer == nil {
		dialer = websocket.DefaultDialer
	}
	conn, resp, err := dialer.DialContext(ctx, endpoint.String(), headers)
	if err != nil && resp != nil {
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return nil, fmt.Errorf("%w: %s", errPairingRejected, resp.Status)
		}
		return nil, fmt.Errorf("connect Sophia daemon channel: %s: %w", resp.Status, err)
	}
	return conn, err
}

var errPairingRejected = errors.New("Sophia rejected the daemon pairing")

var ErrRestartRequested = errors.New("daemon restart requested")

const maxDaemonStreams = 24

func (c Client) Run(ctx context.Context, cfg ClientConfig, worker Runner, host Hello) error {
	if cfg.Credential == "" || cfg.EnvironmentID == "" || cfg.Installation == "" {
		return errors.New("pair this daemon before starting it")
	}
	host.SSHRelay = worker.sshPort != 0

	ctx, cancel := context.WithCancelCause(ctx)
	streams := &clientStreams{slots: semaphore.NewWeighted(maxDaemonStreams), restart: c.Restart, cancel: cancel}
	if c.Restart != nil {
		go streams.watchRestart(ctx)
	}
	defer func() {
		cancel(nil)
		if context.Cause(ctx) != ErrRestartRequested {
			shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			_ = streams.slots.Acquire(shutdown, maxDaemonStreams)
		}
	}()
	wait := time.Second
	for ctx.Err() == nil {
		err := c.connect(ctx, cfg, worker, host, streams, func() { wait = time.Second })
		if errors.Is(err, errPairingRejected) {
			return err
		}
		if ctx.Err() != nil {
			break
		}
		logger.Warnf(ctx, "Sophia connection ended: %v; reconnecting in %s", err, wait)
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
		wait = min(30*time.Second, 2*wait)
	}
	return context.Cause(ctx)
}

type clientStreams struct {
	// Serialize admission with the check for the first idle point after an update.
	mu      sync.Mutex
	slots   *semaphore.Weighted
	restart <-chan struct{}
	cancel  context.CancelCauseFunc
}

func (s *clientStreams) watchRestart(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-s.restart:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.restartIfIdle()
}

func (s *clientStreams) start(ctx context.Context) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.restartIfIdle()
	return ctx.Err() == nil && s.slots.TryAcquire(1)
}

func (s *clientStreams) finish() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.slots.Release(1)
	s.restartIfIdle()
}

// restartIfIdle runs with mu held so a stream cannot start during the handoff.
func (s *clientStreams) restartIfIdle() {
	select {
	case <-s.restart:
		if s.slots.TryAcquire(maxDaemonStreams) {
			s.cancel(ErrRestartRequested)
			s.slots.Release(maxDaemonStreams)
		}
	default:
	}
}

func (c Client) connect(ctx context.Context, cfg ClientConfig, worker Runner, host Hello, streams *clientStreams, connected func()) error {
	base, err := c.ResolvePairedEndpoint(ctx, cfg)
	if err != nil {
		return err
	}
	worker.businessEnv = map[string]string{
		"SOPHIA_BASE_URL":                 cfg.Server,
		"SOPHIA_PAIRED_INSTALLATION":      cfg.Installation,
		"SOPHIA_EXECUTION_ENVIRONMENT_ID": cfg.EnvironmentID,
		// Older sophia-cli releases still read this to resolve the configured entry.
		"SOPHIA_PAIRED_TRUSTED_HOSTS": strings.ToLower(base.Hostname()),
	}
	conn, err := c.dial(ctx, base, cfg, "connect")
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	_ = conn.SetWriteDeadline(time.Now().Add(WriteTimeout))
	if err := conn.WriteJSON(host); err != nil {
		return err
	}
	conn.SetReadLimit(ControlLimit)
	_ = conn.SetReadDeadline(time.Now().Add(3 * Heartbeat))
	conn.SetPingHandler(func(payload string) error {
		_ = conn.SetReadDeadline(time.Now().Add(3 * Heartbeat))
		return conn.WriteControl(websocket.PongMessage, []byte(payload), time.Now().Add(WriteTimeout))
	})
	logger.Infof(ctx, "connected to Sophia at %s as %s", base, cfg.EnvironmentID)
	connected()
	for {
		var request Request
		if err := conn.ReadJSON(&request); err != nil {
			return err
		}
		if streams.start(ctx) {
			go func() {
				defer streams.finish()
				if err := c.serveRequest(ctx, base, cfg, worker, request); err != nil && ctx.Err() == nil {
					logger.Debugf(ctx, "daemon %s request ended: %v", request.Operation, err)
				}
			}()
		}
		// The supervisor can retry requests after the stream handshake times out.
	}
}

func (c Client) serveRequest(ctx context.Context, base *url.URL, cfg ClientConfig, worker Runner, req Request) error {
	if req.ID == "" || strings.ContainsAny(req.ID, "/?#") {
		return errors.New("invalid daemon request identifier")
	}
	dialCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	conn, err := c.dial(dialCtx, base, cfg, "streams/"+req.ID)
	cancel()
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	conn.SetReadLimit(ControlLimit)
	if req.Operation == OpACP {
		return c.serveProvider(ctx, cfg, worker, req, conn)
	}
	return worker.Serve(ctx, req, conn)
}
