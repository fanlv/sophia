package acp

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"sync"

	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/types/model"
)

func manusEnvironmentFromSession(resp *pkgacp.SessionResponse) string {
	selection := resp.ModeConfigSelect()
	if selection == nil || selection.ConfigID != "execution_device" {
		return ""
	}
	for _, option := range selection.Options {
		if option.Value == selection.CurrentValue {
			return model.ManusEnvironmentName(option.Name)
		}
	}
	return ""
}

// Pending decisions belong to one live reverse request. Each gets a fresh
// ID, including when the same Manus event is redisplayed after a reconnect.
type ManusConfirmations struct {
	mu      sync.Mutex
	pending map[string]*pendingConfirmation
}

type pendingConfirmation struct {
	card   model.ManusConfirmation
	answer chan model.ManusDecision
}

func (m *ManusConfirmations) Current(sid string) *model.ManusConfirmation {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.pending[sid]; p != nil {
		return &p.card
	}
	return nil
}

func (m *ManusConfirmations) Wait(ctx, run context.Context, sid string, card model.ManusConfirmation, changed func()) (model.ManusDecision, error) {
	card.ID = rand.Text()
	p := &pendingConfirmation{card: card, answer: make(chan model.ManusDecision, 1)}
	m.mu.Lock()
	if m.pending == nil {
		m.pending = make(map[string]*pendingConfirmation)
	}
	if m.pending[sid] != nil {
		m.mu.Unlock()
		return model.ManusDecision{}, errors.New("Manus confirmation already pending")
	}
	m.pending[sid] = p
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		if m.pending[sid] == p {
			delete(m.pending, sid)
		}
		m.mu.Unlock()
		changed()
	}()
	changed()
	select {
	case d := <-p.answer:
		return d, nil
	case <-ctx.Done():
		return model.ManusDecision{}, ctx.Err()
	case <-run.Done():
		return model.ManusDecision{}, run.Err()
	}
}

func (m *ManusConfirmations) Resolve(sid string, d model.ManusDecision) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.pending[sid]
	if p == nil || d.ID != p.card.ID {
		return errors.New("Manus confirmation expired or already answered")
	}
	switch p.card.Kind {
	case "question":
		if d.Action != "answer" || strings.TrimSpace(d.Text) == "" {
			return errors.New("an answer is required")
		}
	case "terminalExecute", "apiHighCreditNotice":
		if p.card.Command == "" || (d.Action != "accept" && d.Action != "reject") {
			return errors.New("invalid Manus decision")
		}
	case "external":
		if d.Action != "sync" {
			return errors.New("review this action in Manus first")
		}
	default:
		return errors.New("unsupported Manus confirmation")
	}
	delete(m.pending, sid)
	p.answer <- d
	return nil
}
