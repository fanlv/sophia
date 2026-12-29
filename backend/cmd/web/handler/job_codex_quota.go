package handler

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/model"
	"golang.org/x/sync/singleflight"
)

const queueDispatchInterval = 5 * time.Second

type codexQuotaRead struct {
	accountKey string
	checkedAt  time.Time
	quota      codexaccounts.QueueQuota
	err        error
}

type codexQueueQuotas struct {
	mu     sync.Mutex
	latest map[string]codexQuotaRead // one active login per environment
	reads  singleflight.Group
	active sync.Map // at most one resumed turn per environment
}

func (q *codexQueueQuotas) read(environmentID, accountKey string, fetch func() (codexaccounts.QueueQuota, error)) codexQuotaRead {
	value, _, _ := q.reads.Do(environmentID+"\x00"+accountKey, func() (any, error) {
		startedAt := time.Now()
		q.mu.Lock()
		previous := q.latest[environmentID]
		q.mu.Unlock()
		ttl := 15 * time.Second
		if previous.quota.Available != nil && !*previous.quota.Available {
			ttl = job.MessageQueueQuotaPollInterval
		}
		if previous.accountKey == accountKey && startedAt.Sub(previous.checkedAt) < ttl {
			return previous, nil
		}
		quota, err := fetch()
		observation := codexQuotaRead{accountKey: accountKey, checkedAt: time.Now(), quota: quota, err: err}
		q.mu.Lock()
		defer q.mu.Unlock()
		if moreRecent := q.latest[environmentID]; moreRecent.accountKey == accountKey && moreRecent.checkedAt.After(startedAt) {
			return moreRecent, nil
		}
		q.storeLocked(environmentID, observation)
		return observation, nil
	})
	return value.(codexQuotaRead)
}

func (q *codexQueueQuotas) record(environmentID, accountKey string, quota codexaccounts.QueueQuota) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.storeLocked(environmentID, codexQuotaRead{accountKey: accountKey, checkedAt: time.Now(), quota: quota})
}

func (q *codexQueueQuotas) storeLocked(environmentID string, value codexQuotaRead) {
	if q.latest == nil {
		q.latest = make(map[string]codexQuotaRead)
	}
	q.latest[environmentID] = value
}

func (h *Handler) codexQueueAccount(ctx context.Context, environmentID string) (daemon.TurnAccount, error) {
	if environmentID == model.LocalEnvironmentID {
		if h.codexAccounts == nil {
			return daemon.TurnAccount{}, nil
		}
		key, revision, err := h.codexAccounts.QueueLogin()
		return daemon.TurnAccount{LoginKey: key, LiveRevision: revision}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var account daemon.TurnAccount
	err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpProviderAccount, Provider: "codex", Query: "queue-login"}, &account)
	return account, err
}

func (h *Handler) readCodexQueueQuota(ctx context.Context, environmentID, revision string) (codexaccounts.QueueQuota, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if environmentID == model.LocalEnvironmentID {
		return h.codexAccounts.ReadQueueQuota(ctx, revision)
	}
	var quota codexaccounts.QueueQuota
	err := h.environments.Call(ctx, environmentID, daemon.Request{
		Operation: daemon.OpProviderAccount, Provider: "codex", Query: "queue-quota", Version: revision,
	}, &quota)
	return quota, err
}

func (h *Handler) confirmCodexQuotaExhausted(ctx context.Context, environmentID, accountKey string) (int64, bool) {
	if accountKey == "" || ctx.Err() != nil {
		return 0, false
	}
	account, err := h.codexQueueAccount(ctx, environmentID)
	if err != nil {
		logger.Warnf(ctx, "[job.queue] verify Codex login after prompt rejection on %s: %v", environmentID, err)
		return 0, false
	}
	if account.LoginKey != accountKey {
		return 0, false
	}
	// A reading taken before the rejected prompt may no longer describe the
	// account. Recheck the provider directly using the verified login revision.
	quota, err := h.readCodexQueueQuota(ctx, environmentID, account.LiveRevision)
	if err != nil {
		logger.Warnf(ctx, "[job.queue] verify Codex quota after prompt rejection on %s: %v", environmentID, err)
		return 0, false
	}
	if quota.Available == nil || ctx.Err() != nil {
		return 0, false
	}
	h.codexQueueQuotas.record(environmentID, accountKey, quota)
	return quota.ResetAt, !*quota.Available
}

func (h *Handler) prepareCodexQueueQuota(ctx context.Context, environmentID string, item model.QueuedJobMessage) (string, func(), error) {
	var release func()
	if item.QuotaAccountKey != "" {
		if _, busy := h.codexQueueQuotas.active.LoadOrStore(environmentID, struct{}{}); busy {
			return "", nil, queueQuotaWait(item, model.MessageQueueWaitDispatch, queueDispatchInterval, nil)
		}
		release = func() { h.codexQueueQuotas.active.Delete(environmentID) }
	}
	admitted := false
	defer func() {
		if !admitted && release != nil {
			release()
		}
	}()

	account, err := h.codexQueueAccount(ctx, environmentID)
	if err != nil && item.QuotaAccountKey != "" {
		return "", nil, queueQuotaWait(item, model.MessageQueueWaitQuota, job.MessageQueueQuotaPollInterval, err)
	}
	if item.QuotaAccountKey != "" && account.LoginKey != item.QuotaAccountKey {
		return "", nil, queueQuotaWait(item, model.MessageQueueWaitAccount, job.MessageQueueQuotaPollInterval, nil)
	}
	if account.LoginKey == "" {
		return "", nil, nil
	}
	reading := h.codexQueueQuotas.read(environmentID, account.LoginKey, func() (codexaccounts.QueueQuota, error) {
		return h.readCodexQueueQuota(ctx, environmentID, account.LiveRevision)
	})
	if reading.quota.Available == nil && item.QuotaAccountKey == "" ||
		reading.quota.Available != nil && *reading.quota.Available {
		admitted = true
		return account.LoginKey, release, nil
	}
	wait := queueQuotaWait(item, model.MessageQueueWaitQuota, job.MessageQueueQuotaPollInterval, reading.err)
	wait.AccountKey = account.LoginKey
	if reading.quota.Available != nil {
		wait.Wait.ResetAt = reading.quota.ResetAt
		wait.Wait.NextCheckAt = reading.checkedAt.Add(job.MessageQueueQuotaPollInterval).UnixMilli()
	} else if wait.Cause == nil {
		wait.Cause = errors.New("Codex did not report whether the subscription quota is available")
	}
	return "", nil, wait
}

func queueQuotaWait(item model.QueuedJobMessage, reason string, delay time.Duration, cause error) *job.MessageQueueWaitError {
	wait := model.QueuedMessageWait{Reason: reason, NextCheckAt: time.Now().Add(delay).UnixMilli()}
	if item.Wait != nil {
		wait.ResetAt = item.Wait.ResetAt
	}
	return &job.MessageQueueWaitError{Wait: wait, AccountKey: item.QuotaAccountKey, Cause: cause}
}
