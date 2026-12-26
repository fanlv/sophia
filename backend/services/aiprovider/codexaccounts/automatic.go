package codexaccounts

import (
	"context"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

// QuotaFailure distinguishes a definite limit from a transient throttle.
func QuotaFailure(err error) (definite, relevant bool) {
	if err == nil {
		return false, false
	}
	definite = acp.IsCodexQuotaExceeded(err)
	text := strings.ToLower(err.Error())
	return definite, definite || strings.Contains(text, "usage_limit") || strings.Contains(text, "rate limit") ||
		strings.Contains(text, "rate_limit") || strings.Contains(text, "quota exceeded")
}

// SwitchAfterQuota verifies the account used for the failed prompt before trying a saved account.
func (s *Service) SwitchAfterQuota(ctx context.Context, failed *model.CodexAccountResponse, quotaExceeded bool, enabled func() bool) bool {
	if ctx.Err() != nil || failed == nil || failed.Current.Account == nil ||
		failed.Current.Account.AuthType != "chatgpt" || failed.Current.BlockedReason != "" || !enabled() {
		return false
	}

	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	s.autoSwitchMu.Lock()
	defer s.autoSwitchMu.Unlock()
	if ctx.Err() != nil {
		return false
	}
	state, err := s.List(ctx)
	if err != nil {
		logger.Warnf(ctx, "[codex.accounts] automatic switch could not read account state: %v", err)
		return false
	}
	if state.LiveRevision != failed.LiveRevision || state.Current.BlockedReason != "" || len(state.Accounts) == 0 {
		return false
	}
	// Transient throttling needs an independent quota check. A definitive
	// turn error can report a model limit before it appears in account usage.
	if !quotaExceeded {
		current, err := s.CurrentQuota(ctx, state.LiveRevision)
		if err != nil {
			logger.Warnf(ctx, "[codex.accounts] automatic switch could not verify current quota: %v", err)
			return false
		}
		if !codexQuotaReached(current) {
			return false
		}
	}

	for _, candidate := range state.Accounts {
		if candidate.AuthType != "chatgpt" || candidate.ID == state.Current.ManagedID ||
			candidate.AccountID == failed.Current.Account.AccountID && candidate.WorkspaceID == failed.Current.Account.WorkspaceID {
			continue
		}
		next, err := s.SavedQuota(ctx, candidate.ID, state.Revision)
		if ctx.Err() != nil {
			return false
		}
		if err != nil {
			logger.Infof(ctx, "[codex.accounts] automatic switch could not verify saved quota: %v", err)
			continue
		}
		if codexQuotaReached(next) || next.PrimaryWindow == nil && next.SecondaryWindow == nil {
			continue
		}
		if !enabled() {
			return false
		}
		_, err = s.Mutate(ctx, "activate", candidate.ID, model.CodexAccountMutation{
			Revision: state.Revision, LiveRevision: state.LiveRevision, OperationID: uuid.NewString(),
		})
		if err != nil {
			logger.Infof(ctx, "[codex.accounts] automatic switch skipped: %v", err)
			return false
		}
		logger.Infof(ctx, "[codex.accounts] selected a saved account with quota")
		return true
	}
	logger.Infof(ctx, "[codex.accounts] no other saved account with confirmed quota")
	return false
}

func codexQuotaReached(usage model.CodexUsage) bool {
	return usage.PrimaryWindow != nil && usage.PrimaryWindow.UsedPercent >= 100 ||
		usage.SecondaryWindow != nil && usage.SecondaryWindow.UsedPercent >= 100 ||
		usage.SpendLimit != nil && usage.SpendLimit.Reached
}
