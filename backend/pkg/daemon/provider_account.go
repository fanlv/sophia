package daemon

import (
	"context"
	"fmt"
	"time"

	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/gorilla/websocket"
)

type TurnAccount struct {
	ID           string `json:"id"`
	LiveRevision string `json:"liveRevision,omitempty"`
	LoginKey     string `json:"loginKey,omitempty"`
}

func (r Runner) providerAccount(ctx context.Context, req Request, conn *websocket.Conn) error {
	state := r.providersState
	if state == nil {
		return WriteReply(conn, TurnAccount{}, nil)
	}
	switch req.Query {
	case "queue-login":
		if req.Provider != "codex" {
			return WriteReply(conn, nil, fmt.Errorf("subscription quota queue is only available for Codex"))
		}
		key, revision, err := state.codex.QueueLogin()
		return WriteReply(conn, TurnAccount{LoginKey: key, LiveRevision: revision}, err)
	case "queue-quota":
		if req.Provider != "codex" || req.Version == "" {
			return WriteReply(conn, nil, fmt.Errorf("the current Codex account revision is required"))
		}
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		quota, err := state.codex.ReadQueueQuota(ctx, req.Version)
		return WriteReply(conn, quota, err)
	case "":
	default:
		return WriteReply(conn, nil, fmt.Errorf("unknown account action %q", req.Query))
	}
	if req.Provider != "codex" {
		return WriteReply(conn, TurnAccount{ID: state.accounts.ActiveProfileID(req.Provider)}, nil)
	}
	current, err := state.codex.List(ctx)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	account := TurnAccount{ID: current.Current.ManagedID, LiveRevision: current.LiveRevision,
		LoginKey: codexaccounts.LoginKey(current.Current)}
	if account.ID == "" && current.Current.Account != nil {
		account.ID = current.Current.Account.AccountID
	}
	return WriteReply(conn, account, nil)
}
