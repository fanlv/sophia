package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"runtime"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	ProtocolVersion   = 2
	APIPath           = "/api/v1/execution"
	EnvironmentHeader = "X-Sophia-Environment"
	WriteTimeout      = 10 * time.Second
	Heartbeat         = 10 * time.Second
	ControlLimit      = 2 << 20
	StreamFrameLimit  = 64 << 10
	SSHInputEOF       = "eof"

	OpStat             = "stat"
	OpResolveWorkdir   = "resolve-workdir"
	OpList             = "list"
	OpMkdir            = "mkdir"
	OpSearch           = "search"
	OpReaderSearch     = "reader-search"
	OpRead             = "read"
	OpWrite            = "write"
	OpGit              = "git"
	OpACP              = "acp"
	OpTerminal         = "terminal"
	OpSSH              = "ssh"
	OpProviders        = "providers"
	OpStageAttachment  = "stage-attachment"
	OpShell            = "shell"
	OpHook             = "hook"
	OpShellWithProxy   = "shell-with-proxy"
	OpHookWithProxy    = "hook-with-proxy"
	OpGenerateText     = "generate-text"
	OpProviderUsage    = "provider-usage"
	OpProviderVersion  = "provider-version"
	OpProviderPreview  = "provider-preview"
	OpProviderAccount  = "provider-account"
	OpProviderManage   = "provider-manage"
	OpProviderSettings = "provider-settings"
	OpProviderProxy    = "provider-proxy"
	OpSkills           = "skills"
	OpCleanupJob       = "cleanup-job"
	OpSystemStats      = "system-stats"
)

const (
	ProxyRoutingQuery     = "explicit-routing"
	SaveProxyRoutingQuery = "save-explicit-routing"
)

type Hello struct {
	Protocol int    `json:"protocol"`
	Hostname string `json:"hostname"`
	OS       string `json:"os"`
	Arch     string `json:"arch"`
	User     string `json:"user"`
	Version  string `json:"version"`
	SSHRelay bool   `json:"sshRelay,omitempty"`
}

func HostInfo(version string) Hello {
	host, _ := os.Hostname()
	info := Hello{Protocol: ProtocolVersion, Hostname: host, OS: runtime.GOOS, Arch: runtime.GOARCH, Version: version}
	if current, err := user.Current(); err == nil {
		info.User = current.Username
	}
	return info
}

type PairRequest struct {
	Code string `json:"code"`
	Host Hello  `json:"host"`
}

type Pairing struct {
	EnvironmentID string `json:"environmentId"`
	Installation  string `json:"installation"`
	Credential    string `json:"credential"`
}

type Request struct {
	ID            string          `json:"id"`
	Operation     string          `json:"operation"`
	Roots         []string        `json:"roots,omitempty"`
	Scope         string          `json:"scope,omitempty"`
	Path          string          `json:"path,omitempty"`
	Provider      string          `json:"provider,omitempty"`
	Program       string          `json:"program,omitempty"`
	Args          []string        `json:"args,omitempty"`
	Query         string          `json:"query,omitempty"`
	ShowHidden    bool            `json:"showHidden,omitempty"`
	Version       string          `json:"version,omitempty"`
	Size          int64           `json:"size,omitempty"`
	TimeoutMillis int64           `json:"timeoutMillis,omitempty"`
	Data          json.RawMessage `json:"data,omitempty"`
}

type Reply struct {
	Error string          `json:"error,omitempty"`
	Code  string          `json:"code,omitempty"`
	Data  json.RawMessage `json:"data,omitempty"`
}

var (
	ErrPathPermission         = errors.New("path is outside the authorized roots")
	ErrFileConflict           = errors.New("file version conflict")
	ErrInvalidProviderRequest = errors.New("invalid AI Provider request")
)

func (r Reply) Err() error {
	if r.Error == "" {
		return nil
	}
	switch r.Code {
	case "not_found":
		return fmt.Errorf("%w: %s", os.ErrNotExist, r.Error)
	case "forbidden":
		return fmt.Errorf("%w: %s", ErrPathPermission, r.Error)
	case "invalid_provider_request":
		return fmt.Errorf("%w: %s", ErrInvalidProviderRequest, r.Error)
	case "conflict":
		return fmt.Errorf("%w: %s", ErrFileConflict, r.Error)
	default:
		return errors.New(r.Error)
	}
}

func WriteReply(conn *websocket.Conn, value any, err error) error {
	var reply Reply
	if err == nil && value != nil {
		reply.Data, err = json.Marshal(value)
		if size := len(reply.Data) + len("{\"data\":}\n"); size > ControlLimit {
			reply.Data = nil
			err = fmt.Errorf("daemon reply exceeds the %d-byte message limit (%d bytes)", ControlLimit, size)
		}
	}
	if err != nil {
		reply.Error = err.Error()
		switch {
		case errors.Is(err, os.ErrNotExist):
			reply.Code = "not_found"
		case errors.Is(err, ErrPathPermission), errors.Is(err, os.ErrPermission):
			reply.Code = "forbidden"
		case errors.Is(err, ErrInvalidProviderRequest):
			reply.Code = "invalid_provider_request"
		case errors.Is(err, ErrFileConflict):
			reply.Code = "conflict"
		}
	}
	_ = conn.SetWriteDeadline(time.Now().Add(WriteTimeout))
	return conn.WriteJSON(reply)
}

type Stream struct {
	RequestID string
	Conn      *websocket.Conn
	OnClose   func()
	closeOnce sync.Once
	reader    io.Reader
}

func (s *Stream) Close() error {
	err := s.Conn.Close()
	s.closeOnce.Do(func() {
		if s.OnClose != nil {
			s.OnClose()
		}
	})
	return err
}

func (s *Stream) Read(buf []byte) (int, error) {
	for {
		if s.reader == nil {
			kind, r, err := s.Conn.NextReader()
			if websocket.IsCloseError(err, websocket.CloseNormalClosure) {
				return 0, io.EOF
			}
			if err != nil {
				return 0, err
			}
			if kind != websocket.BinaryMessage {
				return 0, fmt.Errorf("expected binary daemon stream frame")
			}
			s.reader = r
		}
		n, err := s.reader.Read(buf)
		if err != io.EOF {
			return n, err
		}
		s.reader = nil
		if n != 0 {
			return n, nil
		}
	}
}

func (s *Stream) Write(data []byte) (int, error) {
	written := 0
	for len(data) > 0 {
		size := min(len(data), StreamFrameLimit)
		_ = s.Conn.SetWriteDeadline(time.Now().Add(WriteTimeout))
		if err := s.Conn.WriteMessage(websocket.BinaryMessage, data[:size]); err != nil {
			return written, err
		}
		written += size
		data = data[size:]
	}
	return written, nil
}

func (s *Stream) Finish() error {
	return s.Conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(WriteTimeout))
}
