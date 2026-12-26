package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/gorilla/websocket"
)

type TurnAccount struct {
	ID           string `json:"id"`
	LiveRevision string `json:"liveRevision,omitempty"`
	AutoSwitch   bool   `json:"autoSwitch,omitempty"`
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
	current, err := state.codex.List(ctx)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	enabled := func() bool {
		on, _ := state.accounts.CodexAutoSwitchSetting()
		return on
	}
	if req.Query == "" {
		account := TurnAccount{ID: current.Current.ManagedID, LiveRevision: current.LiveRevision, AutoSwitch: enabled()}
		if account.ID == "" && current.Current.Account != nil {
			account.ID = current.Current.Account.AccountID
		}
		return WriteReply(conn, account, nil)
	}
	if req.Query != "quota" && req.Query != "limit" {
		return WriteReply(conn, nil, fmt.Errorf("unknown account action %q", req.Query))
	}
	var expected TurnAccount
	if err := json.Unmarshal(req.Data, &expected); err != nil {
		return WriteReply(conn, nil, err)
	}
	if expected.LiveRevision == "" || expected.LiveRevision != current.LiveRevision {
		return WriteReply(conn, false, nil)
	}
	switched := state.codex.SwitchAfterQuota(ctx, current, req.Query == "limit", enabled)
	return WriteReply(conn, switched, nil)
}
