package handler

import (
	"context"
	"encoding/json"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) checkCodexAutomaticSwitch(ctx context.Context, failed *model.CodexAccountResponse, runErr error) bool {
	definite, relevant := codexaccounts.QuotaFailure(runErr)
	if !relevant || h.aiProviderAccounts == nil || h.codexAccounts == nil {
		return false
	}
	return h.codexAccounts.SwitchAfterQuota(ctx, failed, definite, func() bool {
		on, _ := h.aiProviderAccounts.CodexAutoSwitchSetting()
		return on
	})
}

func (h *Handler) checkRemoteCodexAutomaticSwitch(ctx context.Context, id string, account daemon.TurnAccount, runErr error) bool {
	definite, relevant := codexaccounts.QuotaFailure(runErr)
	if !account.AutoSwitch || !relevant || ctx.Err() != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	release, err := h.beginRemoteProviderChange(ctx, id, "codex", false)
	if err != nil {
		return false
	}
	defer release()
	query := "quota"
	if definite {
		query = "limit"
	}
	data, err := json.Marshal(account)
	if err != nil {
		return false
	}
	var switched bool
	err = h.environments.Call(ctx, id, daemon.Request{
		Operation: daemon.OpProviderAccount, Provider: "codex", Query: query, Data: data,
	}, &switched)
	if err != nil {
		logger.Infof(ctx, "[codex.accounts] automatic switch on %s: %v", id, err)
	}
	return err == nil && switched
}
