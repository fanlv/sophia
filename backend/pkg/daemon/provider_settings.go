package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/services/aiprovider/accounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/authentication"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/codexaccounts"
	"github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiprovider/loginsync"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

const (
	CodexLoginSyncExport = "codex-login-sync-export"
	CodexLoginSyncImport = "codex-login-sync-import"
)

// serveProviderSettings handles AI Provider settings on the execution machine.
func (r Runner) serveProviderSettings(ctx context.Context, req Request, conn *websocket.Conn) error {
	timeout := 90 * time.Second
	switch req.Query {
	case "install", "upgrade", "uninstall":
		timeout = 15 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := startCommand(conn, cancel); err != nil {
		return err
	}
	if r.providersState == nil {
		return WriteReply(conn, nil, fmt.Errorf("Provider settings are unavailable"))
	}
	result, err := r.providersState.settings(ctx, req)
	switch {
	case errors.Is(err, accounts.ErrConflict), errors.Is(err, codexaccounts.ErrConflict),
		errors.Is(err, install.ErrInstallInFlight), errors.Is(err, authentication.ErrInProgress):
		err = fmt.Errorf("%w: %v", ErrFileConflict, err)
	case errors.Is(err, accounts.ErrInvalid), errors.Is(err, codexaccounts.ErrLoginSyncUnavailable),
		errors.Is(err, probe.ErrUnknownAIProviderID), errors.Is(err, probe.ErrManualUpgradeOnly),
		errors.Is(err, probe.ErrManualInstallOnly), errors.Is(err, probe.ErrAIProviderNotInstalled),
		errors.Is(err, probe.ErrNotUninstallable), errors.Is(err, codexaccounts.ErrInvalidReset):
		err = invalidProviderRequest(err)
	}
	return WriteReply(conn, result, err)
}

func invalidProviderRequest(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, codexaccounts.ErrConflict) || errors.Is(err, authentication.ErrInProgress) {
		return err
	}
	return fmt.Errorf("%w: %v", ErrInvalidProviderRequest, err)
}

func (s *providerState) settings(ctx context.Context, req Request) (any, error) {
	id := req.Provider
	switch req.Query {
	case "catalog", "catalog-detail":
		items, err := s.catalog.ListItems(ctx)
		if err != nil {
			return nil, err
		}
		for i := range items {
			probe.ProjectCatalogStatus(&items[i], s.GetACPEnvVersion(items[i].AIProviderID))
		}
		if req.Query == "catalog" {
			return model.AIProviderCatalogResponse{AIProviders: items, AccountProviders: catalog.AccountDirectory()}, nil
		}
		for _, item := range items {
			if item.AIProviderID == id {
				revisions, err := s.catalog.BuiltinRevisions(ctx, id)
				return model.AIProviderCatalogDetailResponse{AIProvider: item, Revisions: revisions}, err
			}
		}
		return nil, fmt.Errorf("%w: AI Provider %q", os.ErrNotExist, id)
	case "versions":
		items, checkedAt, err := s.versions.Check(ctx, req.Version == "1")
		return model.AIProviderVersionCheckResponse{AIProviders: items, CheckedAt: checkedAt}, err
	case "environment":
		return s.environmentSettings(), nil
	case "save-environment", "patch-environment", "proxy-binding", "save-proxy-binding":
		return s.providerEnvironmentSettings(ctx, req)
	case "install", "upgrade", "uninstall":
		var input model.AIProviderUninstallRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		result, err := s.installProvider(ctx, id, input.Component, req.Query, input.Force)
		return model.AIProviderInstallResponse{Result: result}, err
	case "uninstall-preview":
		steps, err := s.probe.UninstallPlan(ctx, id, req.Path)
		result := model.AIProviderUninstallPreview{Commands: []string{}, BlockingJobIDs: []string{}}
		if errors.Is(err, probe.ErrNotUninstallable) {
			result.ManualReason = err.Error()
			return result, nil
		}
		for _, step := range steps {
			result.Commands = append(result.Commands, step.Display)
		}
		return result, err
	case "revalidate":
		return s.revalidate(ctx, id, req.Version)
	case "account-names":
		names := s.accounts.SavedAccountNames()
		snapshot, err := s.codex.List(ctx)
		if err != nil {
			return nil, err
		}
		for _, account := range snapshot.Accounts {
			names["codex"] = append(names["codex"], account.Name)
		}
		return map[string]any{"code": 0, "names": names}, nil
	case "account-info":
		return s.accountInfo(ctx, id, req.Path)
	case "login-sync-export", "login-sync-import", "login-file-import", CodexLoginSyncExport, CodexLoginSyncImport:
		return s.syncLogin(ctx, req)
	case "account-usage":
		version := s.GetACPEnvVersion(id)
		ctx, release, err := acp.TrackRuntimeOperation(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrFileConflict, err)
		}
		defer release()
		result, err := s.accounts.Usage(ctx, s.usage, id, req.Path)
		if err == nil && s.GetACPEnvVersion(id) != version {
			err = fmt.Errorf("%w while reading %s usage; refresh again", accounts.ErrConflict, id)
		}
		return result, err
	case "account-models":
		version := s.GetACPEnvVersion(id)
		ctx, release, err := acp.TrackRuntimeOperation(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrFileConflict, err)
		}
		defer release()
		result, err := s.accounts.Models(ctx, id)
		if err == nil && s.GetACPEnvVersion(id) != version {
			err = fmt.Errorf("%w while reading %s models; refresh again", accounts.ErrConflict, id)
		}
		return result, err
	case "account-mutate":
		var input model.AIProviderAccountMutation
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		err := s.mutateAccount(ctx, id, input, false)
		return map[string]int{"code": 0}, err
	case "auth-info":
		info, err := s.auth.Info(ctx, id)
		return info, invalidProviderRequest(err)
	case "auth-start":
		var input model.AIProviderAuthRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		attempt, err := s.auth.Start(ctx, id, input)
		return map[string]any{"code": 0, "attempt": attempt}, invalidProviderRequest(err)
	case "auth-status":
		attempt, err := s.auth.Read(id, req.Path)
		return map[string]any{"code": 0, "attempt": attempt}, providerAttemptError(err)
	case "auth-cancel":
		return map[string]int{"code": 0}, providerAttemptError(s.auth.Cancel(id, req.Path))
	case "codex-list", "codex-usage", "codex-reset", "codex-mutate", "codex-login", "codex-login-status", "codex-login-cancel":
		return s.codexSettings(ctx, req)
	default:
		return nil, fmt.Errorf("unknown Provider settings operation %q", req.Query)
	}
}

func (s *providerState) syncLogin(ctx context.Context, req Request) (any, error) {
	entry, ok := catalog.FindAccountEntry(req.Provider)
	allCodexAccounts := req.Query == CodexLoginSyncExport || req.Query == CodexLoginSyncImport
	if !ok || allCodexAccounts && req.Provider != "codex" || req.Query == "login-file-import" && entry.LoginImportFile == "" ||
		req.Query != "login-file-import" && !entry.LoginSync {
		return nil, fmt.Errorf("%w: %q does not support this login transfer", accounts.ErrInvalid, req.Provider)
	}
	service := loginsync.Service{Accounts: s.accounts, Codex: s.codex}
	if req.Query == "login-sync-export" || req.Query == CodexLoginSyncExport {
		return service.Export(ctx, req.Provider, allCodexAccounts)
	}
	var transfer loginsync.Transfer
	if json.Unmarshal(req.Data, &transfer) != nil || (transfer.CodexAccounts != nil) != allCodexAccounts {
		return nil, fmt.Errorf("%w: malformed login transfer", accounts.ErrInvalid)
	}
	changesCurrent := loginsync.ChangesCurrentLogin(req.Provider)
	if changesCurrent {
		release, err := s.beginMaintenance(ctx, req.Provider, false)
		if err != nil {
			return nil, err
		}
		defer release()
	}
	if err := service.Import(ctx, req.Provider, transfer); err != nil {
		return nil, err
	}
	if changesCurrent {
		s.invalidate(req.Provider)
	}
	return map[string]int{"code": 0}, nil
}

func (s *providerState) providerEnvironmentSettings(ctx context.Context, req Request) (any, error) {
	provider, ok := catalog.FindBuiltinByID(req.Provider)
	if !ok {
		return nil, invalidProviderRequest(fmt.Errorf("AI Provider %q is unavailable", req.Provider))
	}
	if req.Query == "proxy-binding" {
		return s.proxy.ProviderBinding(req.Provider), nil
	}
	var update func([]model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error)
	var bound *bool
	switch req.Query {
	case "save-environment":
		var input model.AIProviderEnvSaveRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		if input.Entries == nil {
			return nil, invalidProviderRequest(fmt.Errorf("entries must be an array"))
		}
		entries := model.NormalizeACPEnvEntries(input.Entries)
		for _, entry := range entries {
			if strings.ContainsAny(entry.Key, "=\x00") || strings.ContainsRune(entry.Value, 0) {
				return nil, invalidProviderRequest(fmt.Errorf("invalid Provider environment variable %q", entry.Key))
			}
		}
		update = func(_ []model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error) { return entries, nil }
	case "patch-environment":
		var input model.AIProviderEnvPatchRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		update = func(entries []model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error) {
			return input.Apply(model.NormalizeACPEnvEntries(entries))
		}
	case "save-proxy-binding":
		var input model.AIProviderProxyBindingRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		if input.Bound == nil {
			return nil, invalidProviderRequest(fmt.Errorf("bound must be a boolean"))
		}
		release, err := s.beginMaintenance(ctx, req.Provider, false)
		if err != nil {
			return nil, err
		}
		defer release()
		bound = input.Bound
	}
	result, err := s.saveEnvironmentSettings(req.Provider, update, bound)
	if err == nil && result.Changed {
		s.invalidateProbes(req.Provider)
		s.versions.Invalidate()
		if status := (install.Checker{}).Check(install.Definition{Bin: provider.Bin, ACPProgram: provider.ACPProgram}); status.Installed {
			s.probe.ValidateBindingAsync(s.root, catalog.BindingForBuiltin(provider), result.Version, nil)
		}
	}
	return result, err
}

func providerAttemptError(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("%w: %v", os.ErrNotExist, err)
}

func (s *providerState) revalidate(ctx context.Context, id, revision string) (any, error) {
	provider, ok := catalog.FindBuiltinByID(id)
	if !ok {
		return nil, invalidProviderRequest(fmt.Errorf("AI Provider %q is unavailable", id))
	}
	binding := catalog.BindingForBuiltin(provider)
	if revision != "" && revision != binding.Revision {
		return nil, invalidProviderRequest(fmt.Errorf("AI Provider %q revision changed from %q to %q", id, revision, binding.Revision))
	}
	if status := (install.Checker{}).Check(install.Definition{Bin: provider.Bin, ACPProgram: provider.ACPProgram}); !status.Installed {
		return nil, invalidProviderRequest(fmt.Errorf("AI Provider %q is not installed: %s", id, status.Error))
	}
	ctx, release, err := acp.TrackRuntimeOperation(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrFileConflict, err)
	}
	defer release()
	result, err := probe.ValidateBinding(ctx, binding, s.GetACPEnvVersion(id), nil)
	if err != nil && !result.AuthenticationRequired {
		return nil, invalidProviderRequest(err)
	}
	return map[string]any{"code": 0, "validation": result}, nil
}

func (s *providerState) accountInfo(ctx context.Context, id, profile string) (model.AIProviderAccountResponse, error) {
	if id != "codex" {
		return s.accounts.Info(ctx, id, profile)
	}
	snapshot, err := s.codex.List(ctx)
	if err != nil {
		return model.AIProviderAccountResponse{}, invalidProviderRequest(err)
	}
	return accounts.CodexAccountInfo(snapshot), nil
}

func (s *providerState) mutateAccount(ctx context.Context, id string, input model.AIProviderAccountMutation, force bool) error {
	entry, _ := catalog.FindAccountEntry(id)
	deleteProfile := input.Action == "delete" && entry.Profiles == "isolated"
	affectsRuntime := input.Action == "select" || deleteProfile ||
		accounts.ChangesRuntimeCredential(entry, input.Action)
	if !affectsRuntime {
		return s.accounts.Mutate(ctx, id, input)
	}
	release, err := s.beginMaintenance(ctx, id, force || id != "agy" && !deleteProfile)
	if err != nil {
		return err
	}
	defer release()
	if err := s.accounts.Mutate(ctx, id, input); err != nil {
		return err
	}
	s.invalidate(id)
	return nil
}

func (s *providerState) codexSettings(ctx context.Context, req Request) (any, error) {
	switch req.Query {
	case "codex-list":
		state, err := s.codex.List(ctx)
		if err != nil {
			return nil, invalidProviderRequest(err)
		}
		s.decorateCodex(state)
		return state, nil
	case "codex-usage":
		if req.Path == "" {
			return s.codex.CurrentUsage(ctx, req.Version)
		}
		return s.codex.SavedUsage(ctx, req.Path, req.Version)
	case "codex-reset":
		var input model.CodexAccountResetRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		return s.codex.RedeemReset(ctx, input)
	case "codex-mutate", "codex-login":
		var input model.CodexAccountMutation
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		if req.Query == "codex-login" {
			login, err := s.codex.Login(input)
			return model.CodexAccountLoginResponse{Login: login}, invalidProviderRequest(err)
		}
		state, err := s.codex.Mutate(ctx, req.Scope, req.Path, input)
		if err != nil {
			return nil, invalidProviderRequest(err)
		}
		s.decorateCodex(state)
		return state, nil
	case "codex-login-status":
		login, err := s.codex.ReadLogin(req.Path)
		return model.CodexAccountLoginResponse{Login: login}, providerAttemptError(err)
	default:
		return map[string]int{"code": 0}, providerAttemptError(s.codex.CancelLogin(req.Path))
	}
}

func (s *providerState) decorateCodex(state *model.CodexAccountResponse) {
	provider, _ := catalog.FindBuiltinByID("codex")
	if status := (install.Checker{}).Check(install.Definition{Bin: provider.Bin, ACPProgram: provider.ACPProgram}); !status.Installed {
		state.Current.Availability = "not_installed"
		return
	}
	if !state.Current.HasAuth {
		state.Current.Availability = "needs_authentication"
		return
	}
	binding := catalog.BindingForBuiltin(provider)
	version := s.GetACPEnvVersion("codex")
	if entry, ok := probe.CachedAIProviderValidation("codex", binding.Revision, version); ok {
		state.Current.Availability = entry.Availability()
		state.Current.ValidationError, state.Current.ValidatedAt = entry.Error, entry.RefreshedAt
	} else {
		state.Current.Availability = "pending_validation"
		s.probe.ValidateBindingAsync(s.root, binding, version, nil)
	}
}
