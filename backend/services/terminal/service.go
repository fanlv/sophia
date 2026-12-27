package terminal

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

const (
	ticketLifetime      = 20 * time.Second
	maxTerminals        = 24
	maxTerminalsPerUser = 4
)

type ticket struct {
	userID  string
	session [32]byte
	target  RemoteTarget
	expires time.Time
}

// Service limits pending and connected terminals. A ticket is single-use and
// scoped to the login that requested it. Preparing one does not start a shell.
type Service struct {
	mu      sync.Mutex
	tickets map[string]ticket
}

func (s *Service) Prepare(userID string, session [32]byte, workdir string, size model.TerminalSize) (string, error) {
	return s.PrepareForEnvironment(userID, session, workdir, model.LocalEnvironmentID, "", size)
}

func (s *Service) PrepareForEnvironment(userID string, session [32]byte, workdir, environment, scope string, size model.TerminalSize) (string, error) {
	return s.prepare(userID, session, RemoteTarget{EnvironmentID: environment, Workdir: workdir, Scope: scope, Size: size})
}

func (s *Service) PrepareSSH(userID string, session [32]byte, environment string) (string, error) {
	return s.prepare(userID, session, RemoteTarget{EnvironmentID: environment, SSH: true})
}

func (s *Service) prepare(userID string, session [32]byte, target RemoteTarget) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	userCount := 0
	for id, t := range s.tickets {
		if !t.expires.IsZero() && !now.Before(t.expires) {
			delete(s.tickets, id)
		} else if t.userID == userID {
			userCount++
		}
	}
	if len(s.tickets) >= maxTerminals {
		return "", fmt.Errorf("server terminal limit reached (%d)", maxTerminals)
	}
	if userCount >= maxTerminalsPerUser {
		return "", fmt.Errorf("account terminal limit reached (%d)", maxTerminalsPerUser)
	}
	if s.tickets == nil {
		s.tickets = make(map[string]ticket)
	}
	id := uuid.NewString()
	s.tickets[id] = ticket{userID: userID, session: session, target: target, expires: now.Add(ticketLifetime)}
	return id, nil
}

func (s *Service) claim(id string, session [32]byte) (ticket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tickets[id]
	if !ok || t.session != session || !time.Now().Before(t.expires) {
		return ticket{}, errors.New("terminal ticket is invalid, expired or already in use")
	}
	t.expires = time.Time{}
	s.tickets[id] = t
	return t, nil
}

func (s *Service) release(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.tickets, id)
}

type RemoteTarget struct {
	EnvironmentID string
	Workdir       string
	Scope         string
	Size          model.TerminalSize
	SSH           bool
}

type RemoteDialer func(context.Context, RemoteTarget) (*websocket.Conn, func(), error)

func (s *Service) Serve(ctx context.Context, conn *websocket.Conn, id string, session [32]byte, check func(string) error, open RemoteDialer) {
	defer conn.Close()
	t, err := s.claim(id, session)
	if err != nil {
		sendError(conn, err)
		return
	}
	defer s.release(id)

	if err := ctx.Err(); err != nil {
		sendError(conn, err)
		return
	}
	target := t.target
	authorize := func() error { return check(target.EnvironmentID) }
	if err := authorize(); err != nil {
		sendError(conn, err)
		return
	}
	if target.EnvironmentID != model.LocalEnvironmentID {
		remote, closeRemote, err := open(ctx, target)
		if err != nil {
			sendError(conn, err)
			return
		}
		defer closeRemote()
		if target.SSH {
			if err := authorize(); err != nil {
				sendError(conn, err)
				return
			}
			if err := writeJSON(conn, model.TerminalStreamMessage{Type: "ready"}); err != nil {
				return
			}
			logger.Infof(ctx, "[terminal] opened SSH relay user=%s environment=%s", t.userID, target.EnvironmentID)
			defer logger.Infof(ctx, "[terminal] closed SSH relay user=%s environment=%s", t.userID, target.EnvironmentID)
		}
		if err := proxyTerminal(ctx, conn, remote, authorize); err != nil {
			logger.Debugf(ctx, "[terminal] remote session ended user=%s environment=%s: %v", t.userID, target.EnvironmentID, err)
		}
		return
	}
	p, err := startProcess(target.Workdir, target.Size)
	if err != nil {
		logger.Warnf(ctx, "[terminal] start user=%s workdir=%q: %v", t.userID, target.Workdir, err)
		sendError(conn, err)
		return
	}
	logger.Infof(ctx, "[terminal] opened user=%s workdir=%q shell=%q", t.userID, target.Workdir, p.shell)
	defer logger.Infof(ctx, "[terminal] closed user=%s workdir=%q", t.userID, target.Workdir)
	if err := relay(ctx, conn, p, target.Workdir, authorize); err != nil {
		logger.Debugf(ctx, "[terminal] session ended user=%s: %v", t.userID, err)
	}
}

// ServePTY runs the same terminal protocol for a directly connected client or
// a daemon transport. Callers authorize the working directory before opening it.
func ServePTY(ctx context.Context, conn *websocket.Conn, workdir string, size model.TerminalSize, ready func(error) error, authorize func() error, env ...string) error {
	p, err := startProcess(workdir, size, env...)
	if err != nil {
		return ready(err)
	}
	if err := ready(nil); err != nil {
		p.close()
		p.kill()
		_, _ = p.wait()
		return err
	}
	return relay(ctx, conn, p, workdir, authorize)
}
