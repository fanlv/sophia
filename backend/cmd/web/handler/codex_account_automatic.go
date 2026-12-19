package handler

import (
	"context"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/pkg/safe"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

// An error is only the trigger for a read. Account selection requires an
// exhausted window confirmed by the provider and a saved account with quota.
func (h *Handler) checkCodexAutomaticSwitch(runErr error) {
	if runErr == nil || h.aiProviderAccounts == nil || h.codexAccounts == nil {
		return
	}
	enabled, _ := h.aiProviderAccounts.CodexAutoSwitchSetting()
	if !enabled {
		return
	}
	text := strings.ToLower(runErr.Error())
	if !strings.Contains(text, "usage_limit") && !strings.Contains(text, "rate limit") &&
		!strings.Contains(text, "rate_limit") && !strings.Contains(text, "quota exceeded") {
		return
	}
	if !h.codexAutoSwitch.TryLock() {
		return
	}
	safe.Go(h.rootCtx, func() {
		defer h.codexAutoSwitch.Unlock()
		ctx, cancel := context.WithTimeout(h.rootCtx, 30*time.Second)
		defer cancel()
		h.selectCodexAccountWithQuota(ctx)
	})
}

func (h *Handler) selectCodexAccountWithQuota(ctx context.Context) {
	state, err := h.codexAccounts.List(ctx)
	if err != nil || len(state.Accounts) == 0 || state.Current.BlockedReason != "" || !state.Current.HasAuth {
		return
	}
	current, err := h.codexAccounts.CurrentUsage(ctx, state.LiveRevision)
	if err != nil || !codexQuotaReached(current.Usage) {
		return
	}

	for _, candidate := range state.Accounts {
		account := state.Current.Account
		if candidate.ID == state.Current.ManagedID ||
			account != nil && candidate.AccountID != "" && candidate.AccountID == account.AccountID &&
				candidate.WorkspaceID == account.WorkspaceID {
			continue
		}
		next, err := h.codexAccounts.SavedUsage(ctx, candidate.ID, state.Revision)
		if ctx.Err() != nil {
			return
		}
		if err != nil || codexQuotaReached(next.Usage) ||
			next.Usage.PrimaryWindow == nil && next.Usage.SecondaryWindow == nil {
			continue
		}
		if enabled, _ := h.aiProviderAccounts.CodexAutoSwitchSetting(); !enabled {
			return
		}
		_, err = h.codexAccounts.Mutate(ctx, "activate", candidate.ID, model.CodexAccountMutation{
			Revision: state.Revision, LiveRevision: state.LiveRevision, OperationID: uuid.NewString(),
		})
		if err != nil {
			logger.Infof(ctx, "[codex.accounts] automatic switch skipped: %v", err)
		} else {
			logger.Infof(ctx, "[codex.accounts] selected a saved account with quota")
		}
		return
	}
}

func codexQuotaReached(usage model.CodexUsage) bool {
	return usage.PrimaryWindow != nil && usage.PrimaryWindow.UsedPercent >= 100 ||
		usage.SecondaryWindow != nil && usage.SecondaryWindow.UsedPercent >= 100 ||
		usage.SpendLimit != nil && usage.SpendLimit.Reached
}
