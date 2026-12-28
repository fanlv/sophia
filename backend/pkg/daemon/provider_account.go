package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/gorilla/websocket"
)

type TurnAccount struct {
	ID           string `json:"id"`
	LiveRevision string `json:"liveRevision,omitempty"`
	AutoSwitch   bool   `json:"autoSwitch,omitempty"`
	LoginKey     string `json:"loginKey,omitempty"`
}

type CodexQuotaSignal struct {
	LoginKey      string `json:"loginKey,omitempty"`
	LimitExceeded bool   `json:"limitExceeded,omitempty"`
}

func (r Runner) providerAccount(ctx context.Context, req Request, conn *websocket.Conn) error {
	state := r.providersState
	if state == nil {
		return WriteReply(conn, TurnAccount{}, nil)
	}
	if req.Provider != "codex" {
		if req.Query != "" {
			return WriteReply(conn, nil, fmt.Errorf("only Codex supports automatic account switching"))
		}
		return WriteReply(conn, TurnAccount{ID: state.accounts.ActiveProfileID(req.Provider)}, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, 32*time.Second)
	defer cancel()
	enabled := func() bool {
		on, _ := state.accounts.CodexAutoSwitchSetting()
		return on
	}
	switch req.Query {
	case "check":
		var signal CodexQuotaSignal
		if err := json.Unmarshal(req.Data, &signal); err != nil {
			return WriteReply(conn, nil, err)
		}
		check, err := state.codex.CheckAutomaticSwitch(ctx, signal.LoginKey, signal.LimitExceeded, enabled)
		return WriteReply(conn, check, err)
	case "activate":
		var plan codexaccounts.AutomaticSwitchPlan
		if err := json.Unmarshal(req.Data, &plan); err != nil {
			return WriteReply(conn, nil, err)
		}
		// The server has retired idle ACP relays. The remote subprocess can
		// still be exiting and holding its execution lease as this RPC arrives.
		switched, err := state.applyAutomaticCodexSwitch(ctx, plan, enabled)
		return WriteReply(conn, switched, err)
	case "", "quota", "limit":
	default:
		return WriteReply(conn, nil, fmt.Errorf("unknown account action %q", req.Query))
	}
	current, err := state.codex.List(ctx)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	loginKey := codexaccounts.LoginKey(current.Current)
	if req.Query == "" {
		account := TurnAccount{ID: current.Current.ManagedID, LiveRevision: current.LiveRevision, AutoSwitch: loginKey != "" && enabled(), LoginKey: loginKey}
		if account.ID == "" && current.Current.Account != nil {
			account.ID = current.Current.Account.AccountID
		}
		return WriteReply(conn, account, nil)
	}
	// Older servers send a file revision for the one-step switch.
	var expected TurnAccount
	if err := json.Unmarshal(req.Data, &expected); err != nil {
		return WriteReply(conn, nil, err)
	}
	if loginKey == "" || expected.LiveRevision != current.LiveRevision {
		return WriteReply(conn, false, nil)
	}
	check, err := state.codex.CheckAutomaticSwitch(ctx, loginKey, req.Query == "limit", enabled)
	if err != nil || check.Plan == nil {
		return WriteReply(conn, false, err)
	}
	switched, err := state.applyAutomaticCodexSwitch(ctx, *check.Plan, enabled)
	return WriteReply(conn, switched, err)
}

func (s *providerState) applyAutomaticCodexSwitch(ctx context.Context, plan codexaccounts.AutomaticSwitchPlan, enabled func() bool) (bool, error) {
	retryUntil := time.Now().Add(3 * time.Second)
	for {
		switched, err := s.codex.ActivateAutomaticSwitch(ctx, plan, enabled)
		if !errors.Is(err, ErrFileConflict) || time.Now().After(retryUntil) {
			return switched, err
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}
