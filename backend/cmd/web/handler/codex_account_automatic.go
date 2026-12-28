package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/types/model"
)

const (
	codexQuotaPollInterval = 5 * time.Minute
	codexQuotaNearInterval = time.Minute
)

func (h *Handler) checkCodexAutomaticSwitch(ctx context.Context, id string, account daemon.TurnAccount, runErr error) bool {
	definite, relevant := codexaccounts.QuotaFailure(runErr)
	if !relevant || ctx.Err() != nil {
		return false
	}
	if id == model.LocalEnvironmentID {
		if account.LoginKey == "" {
			return false
		}
	} else if !account.AutoSwitch {
		return false
	}
	switched, _ := h.tryCodexAutomaticSwitch(ctx, id, account, definite)
	return switched
}

func (h *Handler) watchCodexQuota(ctx context.Context) {
	ticker := time.NewTicker(codexQuotaNearInterval)
	defer ticker.Stop()
	nextCheck := map[string]time.Time{}
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			for _, environment := range h.environments.List("", true, false) {
				if (environment.ID != model.LocalEnvironmentID && environment.Status != "online") || now.Before(nextCheck[environment.ID]) {
					continue
				}
				_, nearLimit := h.tryCodexAutomaticSwitch(ctx, environment.ID, daemon.TurnAccount{}, false)
				interval := codexQuotaPollInterval
				if nearLimit {
					interval = codexQuotaNearInterval
				}
				nextCheck[environment.ID] = now.Add(interval)
			}
		}
	}
}

func (h *Handler) tryCodexAutomaticSwitch(ctx context.Context, id string, account daemon.TurnAccount, definite bool) (switched, nearLimit bool) {
	if ctx.Err() != nil {
		return false, false
	}
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	signal := daemon.CodexQuotaSignal{LoginKey: account.LoginKey, LimitExceeded: definite}
	var check codexaccounts.AutomaticSwitchCheck
	var err error
	switch {
	case id == model.LocalEnvironmentID:
		enabled := func() bool {
			on, _ := h.aiProviderAccounts.CodexAutoSwitchSetting()
			return on
		}
		check, err = h.codexAccounts.CheckAutomaticSwitch(ctx, signal.LoginKey, definite, enabled)
		if err == nil && check.Plan != nil {
			switched, err = h.codexAccounts.ActivateAutomaticSwitch(ctx, *check.Plan, enabled)
		}
	case account.AutoSwitch && account.LoginKey == "":
		// A daemon from before login keys still accepts its one-step switch.
		query := "quota"
		if definite {
			query = "limit"
		}
		switched, err = h.activateRemoteCodexAccount(ctx, id, query, account)
	default:
		if account.LoginKey == "" {
			readCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			err = h.environments.Call(readCtx, id, daemon.Request{Operation: daemon.OpProviderAccount, Provider: "codex"}, &account)
			cancel()
			if err != nil || !account.AutoSwitch || account.LoginKey == "" {
				return false, false
			}
			signal.LoginKey = account.LoginKey
		}
		body, marshalErr := json.Marshal(signal)
		if marshalErr != nil {
			return false, false
		}
		err = h.environments.Call(ctx, id, daemon.Request{
			Operation: daemon.OpProviderAccount, Provider: "codex", Query: "check", Data: body,
		}, &check)
		if err == nil && check.Plan != nil {
			switched, err = h.activateRemoteCodexAccount(ctx, id, "activate", *check.Plan)
		}
	}
	if err != nil {
		logger.Infof(ctx, "[codex.accounts] automatic switch on %s: %v", id, err)
	}
	return switched, check.NearLimit
}

func (h *Handler) activateRemoteCodexAccount(ctx context.Context, id, query string, input any) (bool, error) {
	release, err := h.beginProviderChange(ctx, id, "codex", false)
	if err != nil {
		return false, err
	}
	defer release()
	data, err := json.Marshal(input)
	if err != nil {
		return false, fmt.Errorf("encode remote Codex switch: %w", err)
	}
	var switched bool
	err = h.environments.Call(ctx, id, daemon.Request{
		Operation: daemon.OpProviderAccount, Provider: "codex", Query: query, Data: data,
	}, &switched)
	return switched, err
}
