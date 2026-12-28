package codexaccounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/usage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var ErrInvalidReset = errors.New("invalid Codex reset request")

func (s *Service) CurrentUsage(ctx context.Context, liveRevision string) (*model.CodexAccountUsageResponse, error) {
	return s.readCurrentUsage(ctx, liveRevision, true)
}

func (s *Service) CurrentQuota(ctx context.Context, liveRevision string) (model.CodexUsage, error) {
	result, err := s.readCurrentUsage(ctx, liveRevision, false)
	if err != nil {
		return model.CodexUsage{}, err
	}
	return result.Usage, nil
}

func (s *Service) readCurrentUsage(ctx context.Context, liveRevision string, includeResetCards bool) (*model.CodexAccountUsageResponse, error) {
	s.mu.Lock()
	client, err := s.currentUsageClient(liveRevision)
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	defer client.Close()
	var result *model.CodexAccountUsageResponse
	if includeResetCards {
		result, err = client.Usage(ctx)
	} else {
		var quota model.CodexUsage
		quota, err = client.Quota(ctx)
		result = &model.CodexAccountUsageResponse{Usage: quota}
	}
	if err != nil {
		return nil, err
	}
	if _, _, err := s.currentUsageFiles(liveRevision); err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Service) SavedUsage(ctx context.Context, accountID, revision string) (*model.CodexAccountUsageResponse, error) {
	client, err := s.savedUsageClient(accountID, revision)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	result, err := client.Usage(ctx)
	if err != nil {
		return nil, err
	}
	// Card IDs are only needed by the live account's redemption flow.
	for i := range result.ResetCards {
		result.ResetCards[i].ID = ""
	}
	return result, nil
}

func (s *Service) quotaForAutomaticSwitch(ctx context.Context, accountID, revision, liveRevision string) (model.CodexUsage, string, error) {
	client, revision, err := s.automaticCandidateClient(ctx, accountID, revision, liveRevision)
	if err != nil {
		return model.CodexUsage{}, revision, err
	}
	defer client.Close()
	readCtx, cancel := context.WithTimeout(ctx, automaticQuotaReadTimeout)
	defer cancel()
	quota, err := client.Quota(readCtx)
	return quota, revision, err
}

func (s *Service) automaticCandidateClient(ctx context.Context, accountID, revision, liveRevision string) (*usage.CodexClient, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, index, err := s.savedUsageAccount(accountID, revision)
	if err != nil {
		return nil, revision, err
	}
	account := &state.Accounts[index]
	home, env, err := s.home()
	if err != nil {
		return nil, revision, err
	}
	if accessTokenExpired(account.Auth) {
		live, err := s.repo.ReadFiles(home)
		if err != nil {
			return nil, revision, err
		}
		if live.Revision() != liveRevision || live.Auth == nil {
			return nil, revision, fmt.Errorf("%w: live Codex login changed before refreshing the saved account", ErrConflict)
		}
		if refreshToken(*live.Auth) == refreshToken(account.Auth) {
			return nil, revision, fmt.Errorf("%w: saved login shares the live Codex refresh token", ErrConflict)
		}
		refreshCtx, cancel := context.WithTimeout(ctx, automaticQuotaReadTimeout)
		err = s.refreshStoredAccount(refreshCtx, state, index, repository.CodexAccountFiles{Auth: &account.Auth, Config: live.Config}, env)
		cancel()
		revision = fmt.Sprint(state.Revision)
		if err != nil {
			return nil, revision, fmt.Errorf("refresh saved Codex login: %w", err)
		}
	}
	client, err := subscriptionUsageClient(account.Auth, env)
	return client, revision, err
}

func (s *Service) savedUsageAccount(accountID, revision string) (*repository.CodexAccountStore, int, error) {
	state, err := s.repo.Load()
	if err != nil {
		return nil, 0, err
	}
	if revision != fmt.Sprint(state.Revision) {
		return nil, 0, fmt.Errorf("%w: saved Codex accounts changed; refresh and try again", ErrConflict)
	}
	index := slices.IndexFunc(state.Accounts, func(account repository.StoredCodexAccount) bool {
		return account.Info.ID == accountID
	})
	if index < 0 {
		return nil, 0, fmt.Errorf("%w: Codex account %q does not exist", ErrConflict, accountID)
	}
	return state, index, nil
}

func (s *Service) savedUsageClient(accountID, revision string) (*usage.CodexClient, error) {
	state, index, err := s.savedUsageAccount(accountID, revision)
	if err != nil {
		return nil, err
	}
	account := state.Accounts[index]
	if accessTokenExpired(account.Auth) {
		return nil, fmt.Errorf("%w: the saved login for %q has expired; switch to the account to refresh it or update its auth.json", ErrConflict, account.Info.Name)
	}
	_, env, err := s.home()
	if err != nil {
		return nil, err
	}
	return subscriptionUsageClient(account.Auth, env)
}

func (s *Service) RedeemReset(ctx context.Context, request model.CodexAccountResetRequest) (model.CodexAccountResetResponse, error) {
	if strings.TrimSpace(request.CreditID) == "" {
		return model.CodexAccountResetResponse{}, fmt.Errorf("%w: credit_id is required", ErrInvalidReset)
	}
	operationID, err := uuid.Parse(request.OperationID)
	if err != nil {
		return model.CodexAccountResetResponse{}, fmt.Errorf("%w: operation_id must be a UUID: %v", ErrInvalidReset, err)
	}
	client, err := s.beginReset(request.LiveRevision)
	if err != nil {
		return model.CodexAccountResetResponse{}, err
	}
	defer func() {
		s.mu.Lock()
		s.resetInProgress = false
		s.mu.Unlock()
	}()
	defer client.Close()

	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	cards, count, err := client.ResetCards(ctx)
	if err != nil {
		return model.CodexAccountResetResponse{}, err
	}
	if !slices.ContainsFunc(cards, func(card model.CodexResetCard) bool { return card.ID == request.CreditID }) {
		outcome := "credit_unavailable"
		if count == 0 {
			outcome = "no_credit"
		}
		return model.CodexAccountResetResponse{Outcome: outcome}, nil
	}

	// Recheck after the provider read. External Codex or environment changes
	// can replace the active files even while Sophia's mutations are blocked.
	if _, _, err := s.currentUsageFiles(request.LiveRevision); err != nil {
		return model.CodexAccountResetResponse{}, err
	}
	return client.RedeemReset(ctx, request.CreditID, operationID.String())
}

func (s *Service) beginReset(liveRevision string) (*usage.CodexClient, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.resetInProgress {
		return nil, fmt.Errorf("%w: a Codex reset card is already being redeemed", ErrConflict)
	}
	client, err := s.currentUsageClient(liveRevision)
	if err != nil {
		return nil, err
	}
	s.resetInProgress = true
	return client, nil
}

func (s *Service) currentUsageClient(liveRevision string) (*usage.CodexClient, error) {
	files, env, err := s.currentUsageFiles(liveRevision)
	if err != nil {
		return nil, err
	}
	if files.Auth == nil {
		return nil, fmt.Errorf("%w: no current Codex login", ErrConflict)
	}
	return subscriptionUsageClient(*files.Auth, env)
}

func subscriptionUsageClient(raw string, env map[string]string) (*usage.CodexClient, error) {
	info, _, err := describe(raw, nil)
	if err != nil {
		return nil, err
	}
	if info.AuthType != "chatgpt" {
		return nil, fmt.Errorf("%w: Codex subscription usage requires a ChatGPT login", ErrConflict)
	}
	var auth codexAuthFile
	if err := json.Unmarshal([]byte(raw), &auth); err != nil {
		return nil, fmt.Errorf("parse Codex auth.json: %w", err)
	}
	return usage.NewCodexClient(env, auth.Tokens.Access, info.WorkspaceID), nil
}

func (s *Service) currentUsageFiles(liveRevision string) (repository.CodexAccountFiles, map[string]string, error) {
	var files repository.CodexAccountFiles
	state, err := s.repo.Load()
	if err != nil {
		return files, nil, err
	}
	if state.Pending != nil {
		return files, nil, fmt.Errorf("%w: interrupted replacement requires recovery", ErrConflict)
	}
	home, env, err := s.home()
	if err != nil {
		return files, nil, err
	}
	files, err = s.repo.ReadFiles(home)
	if err != nil {
		return files, nil, err
	}
	if files.Revision() != liveRevision {
		return files, nil, fmt.Errorf("%w: local Codex files changed; refresh the account and try again", ErrConflict)
	}
	if err := applicationConflict(files.Config, env); err != nil {
		return files, nil, fmt.Errorf("%w: %v", ErrConflict, err)
	}
	return files, env, nil
}
