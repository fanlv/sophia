package codexaccounts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
)

// LoginKey identifies a ChatGPT account and workspace across token refreshes.
func LoginKey(current model.CodexAccountCurrent) string {
	account := current.Account
	if account == nil || account.AuthType != "chatgpt" || current.BlockedReason != "" ||
		account.AccountID == "" && account.WorkspaceID == "" {
		return ""
	}
	key := sha256.Sum256([]byte(strings.Join([]string{current.Home, account.AccountID, account.WorkspaceID}, "\x00")))
	return hex.EncodeToString(key[:])
}

// QueueLogin reads the active identity without reconciling saved accounts.
// It can run while the ACP runtime is pinned against account maintenance.
func (s *Service) QueueLogin() (key, revision string, err error) {
	files, _, err := s.liveUsageFiles()
	if err != nil {
		return "", "", err
	}
	if files.Auth == nil {
		return "", "", nil
	}
	account, _, err := describe(*files.Auth, nil)
	if err != nil {
		return "", "", err
	}
	return LoginKey(model.CodexAccountCurrent{Home: files.Home, Account: &account}), files.Revision(), nil
}

// QueueQuota is the admission decision shared with remote execution hosts.
// Available is nil if the provider did not report a usable quota.
type QueueQuota struct {
	Available *bool `json:"available,omitempty"`
	ResetAt   int64 `json:"resetAt,omitempty"` // Unix milliseconds, for display only
}

func (s *Service) ReadQueueQuota(ctx context.Context, revision string) (QueueQuota, error) {
	quota, err := s.CurrentQuota(ctx, revision)
	if err != nil {
		return QueueQuota{}, err
	}
	return assessQueueQuota(quota, time.Now()), nil
}

func assessQueueQuota(quota model.CodexUsage, now time.Time) QueueQuota {
	available := !quota.LimitReached && (quota.Allowed == nil || *quota.Allowed)
	known := !available || quota.Allowed != nil
	var resetAt int64
	for _, window := range []*model.UsageWindow{quota.PrimaryWindow, quota.SecondaryWindow} {
		if window == nil {
			continue
		}
		known = true
		if window.UsedPercent >= 100 {
			available = false
			resetAt = max(resetAt, window.ResetAt)
		}
	}
	if spend := quota.SpendLimit; spend != nil && (spend.Reached || spend.UsedPercent != nil && *spend.UsedPercent >= 100 ||
		spend.Limit != nil && spend.Remaining != nil && *spend.Remaining <= 0) {
		available, known = false, true
		resetAt = max(resetAt, spend.ResetAt)
	}
	if !known {
		return QueueQuota{}
	}
	result := QueueQuota{Available: &available}
	if resetAt > now.Unix() {
		result.ResetAt = time.Unix(resetAt, 0).UnixMilli()
	}
	return result
}
