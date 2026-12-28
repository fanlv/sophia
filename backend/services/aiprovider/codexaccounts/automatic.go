package codexaccounts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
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
		strings.Contains(text, "rate_limit") || strings.Contains(text, "ratelimitexceeded") ||
		strings.Contains(text, "quota exceeded") || strings.Contains(text, "too many requests") ||
		strings.Contains(text, "status: 429") || strings.Contains(text, "http 429")
}

// LoginKey identifies the live ChatGPT login across credential refreshes.
func LoginKey(current model.CodexAccountCurrent) string {
	account := current.Account
	if account == nil || account.AuthType != "chatgpt" || current.BlockedReason != "" {
		return ""
	}
	key := sha256.Sum256([]byte(strings.Join([]string{current.Home, account.AccountID, account.WorkspaceID}, "\x00")))
	return hex.EncodeToString(key[:])
}

type AutomaticSwitchPlan struct {
	AccountID    string `json:"accountId"`
	Revision     string `json:"revision"`
	LiveRevision string `json:"liveRevision"`
}

type AutomaticSwitchCheck struct {
	Plan      *AutomaticSwitchPlan `json:"plan,omitempty"`
	NearLimit bool                 `json:"nearLimit,omitempty"`
}

const automaticQuotaReadTimeout = 8 * time.Second

// CheckAutomaticSwitch reads the live account first and only probes replacements
// when it is spent. A turn's limit error applies only to the login that ran it.
func (s *Service) CheckAutomaticSwitch(ctx context.Context, loginKey string, quotaExceeded bool, enabled func() bool) (AutomaticSwitchCheck, error) {
	var result AutomaticSwitchCheck
	if !enabled() {
		return result, nil
	}
	s.autoSwitchMu.Lock()
	defer s.autoSwitchMu.Unlock()
	if ctx.Err() != nil {
		return result, ctx.Err()
	}
	if !enabled() {
		return result, nil
	}
	state, err := s.List(ctx)
	if err != nil {
		return result, err
	}
	key := LoginKey(state.Current)
	if key == "" || loginKey != "" && key != loginKey {
		return result, nil
	}
	active := state.Current.Account
	candidates := slices.DeleteFunc(state.Accounts, func(candidate model.CodexAccount) bool {
		return candidate.AuthType != "chatgpt" || candidate.ID == state.Current.ManagedID ||
			candidate.AccountID == active.AccountID && candidate.WorkspaceID == active.WorkspaceID
	})
	if len(candidates) == 0 {
		return result, nil
	}
	result.NearLimit = quotaExceeded && loginKey != ""
	if !result.NearLimit {
		readCtx, cancel := context.WithTimeout(ctx, automaticQuotaReadTimeout)
		current, err := s.CurrentQuota(readCtx, state.LiveRevision)
		cancel()
		if err != nil {
			return result, fmt.Errorf("read current Codex quota: %w", err)
		}
		now := time.Now().Unix()
		if !codexQuotaReached(current, now) {
			spend := current.SpendLimit
			result.NearLimit = codexWindowsUsed(current, 90, now) || spend != nil && spend.UsedPercent != nil && *spend.UsedPercent >= 90
			return result, nil
		}
		result.NearLimit = true
	}

	revision := state.Revision
	for _, candidate := range candidates {
		var next model.CodexUsage
		next, revision, err = s.quotaForAutomaticSwitch(ctx, candidate.ID, revision, state.LiveRevision)
		if ctx.Err() != nil {
			return result, ctx.Err()
		}
		if err != nil {
			logger.Infof(ctx, "[codex.accounts] automatic switch could not verify saved quota: %v", err)
			continue
		}
		if codexQuotaReached(next, time.Now().Unix()) || next.Allowed == nil && next.PrimaryWindow == nil && next.SecondaryWindow == nil {
			continue
		}
		result.Plan = &AutomaticSwitchPlan{AccountID: candidate.ID, Revision: revision, LiveRevision: state.LiveRevision}
		return result, nil
	}
	return result, nil
}

// ActivateAutomaticSwitch uses the same revision checks and process retirement
// as a manual activation. The saved account's credentials are applied alone.
func (s *Service) ActivateAutomaticSwitch(ctx context.Context, plan AutomaticSwitchPlan, enabled func() bool) (bool, error) {
	if ctx.Err() != nil || !enabled() {
		return false, ctx.Err()
	}
	_, err := s.Mutate(ctx, "activate", plan.AccountID, model.CodexAccountMutation{
		Revision: plan.Revision, LiveRevision: plan.LiveRevision, OperationID: uuid.NewString(),
	})
	if err != nil {
		return false, err
	}
	logger.Infof(ctx, "[codex.accounts] selected a saved account with quota")
	return true, nil
}

func codexQuotaReached(quota model.CodexUsage, now int64) bool {
	return quota.LimitReached || quota.Allowed != nil && !*quota.Allowed ||
		quota.SpendLimit != nil && quota.SpendLimit.Reached || codexWindowsUsed(quota, 100, now)
}

func codexWindowsUsed(quota model.CodexUsage, percent float64, now int64) bool {
	for _, window := range []*model.UsageWindow{quota.PrimaryWindow, quota.SecondaryWindow} {
		if window != nil && window.UsedPercent >= percent && (window.ResetAt <= 0 || window.ResetAt > now) {
			return true
		}
	}
	return false
}
