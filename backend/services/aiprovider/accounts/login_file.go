package accounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

type codeBuddyLogin struct {
	Account struct {
		UID      string `json:"uid"`
		Nickname string `json:"nickname"`
	} `json:"account"`
	Auth struct {
		AccessToken  string `json:"accessToken"`
		RefreshToken string `json:"refreshToken"`
	} `json:"auth"`
}

func codeBuddyLoginPath(env map[string]string) (string, error) {
	homeKey := "HOME"
	if runtime.GOOS == "windows" {
		homeKey = "USERPROFILE"
	}
	home, err := envDirectory(env, homeKey, "")
	if err != nil {
		return "", err
	}
	var base string
	switch runtime.GOOS {
	case "darwin":
		base = filepath.Join(home, "Library", "Application Support")
	case "windows":
		base = effectiveValue(env, "LOCALAPPDATA")
		if base == "" {
			base = filepath.Join(home, "AppData", "Local")
		}
	default:
		base = effectiveValue(env, "XDG_DATA_HOME")
		if base == "" {
			base = filepath.Join(home, ".local", "share")
		}
	}
	entry, _ := catalog.FindAccountEntry("codebuddy")
	return filepath.Join(base, "CodeBuddyExtension", "Data", "Public", "auth", entry.LoginImportFile), nil
}

func parseCodeBuddyLogin(data []byte) (codeBuddyLogin, error) {
	var login codeBuddyLogin
	if json.Unmarshal(data, &login) != nil || login.Account.UID == "" || strings.TrimSpace(login.Auth.AccessToken) == "" {
		return login, fmt.Errorf("%w: use the CodeBuddy CLI's Tencent-Cloud.coding-copilot.info containing a file-based login", ErrInvalid)
	}
	return login, nil
}

func readLoginFile(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > model.MaxAIProviderLoginSyncSize {
		return nil, fmt.Errorf("%w: login file must be a regular file of at most %d KiB", ErrInvalid, model.MaxAIProviderLoginSyncSize>>10)
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, model.MaxAIProviderLoginSyncSize+1))
	if err == nil && len(data) > model.MaxAIProviderLoginSyncSize {
		err = fmt.Errorf("%w: login file exceeds %d KiB", ErrInvalid, model.MaxAIProviderLoginSyncSize>>10)
	}
	return data, err
}

func (s *Service) CodeBuddyLoginExport() (string, error) {
	path, err := codeBuddyLoginPath(s.Environment("codebuddy"))
	if err != nil {
		return "", err
	}
	data, err := readLoginFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("%w: no CodeBuddy CLI login file at %s", ErrInvalid, path)
	}
	if err != nil {
		return "", err
	}
	if _, err := parseCodeBuddyLogin(data); err != nil {
		return "", err
	}
	return string(data), nil
}

func (s *Service) ImportLoginFile(ctx context.Context, provider, login string) error {
	if len(login) == 0 || len(login) > model.MaxAIProviderLoginSyncSize {
		return fmt.Errorf("%w: login file must be nonempty and at most %d KiB", ErrInvalid, model.MaxAIProviderLoginSyncSize>>10)
	}
	env := s.Environment(provider)
	data := []byte(login)
	switch provider {
	case "codebuddy":
		if _, err := parseCodeBuddyLogin(data); err != nil {
			return err
		}
		path, err := codeBuddyLoginPath(env)
		if err != nil {
			return err
		}
		return writeLoginFile(path, data)
	case "claude":
		return s.importClaudeLogin(data)
	case "grok":
		if !validGrokLogin(data) {
			return fmt.Errorf("%w: auth.json does not contain a Grok CLI login", ErrInvalid)
		}
		root, err := envDirectory(env, "GROK_HOME", ".grok")
		if err != nil {
			return err
		}
		return writeLoginFile(filepath.Join(root, "auth.json"), data)
	case "opencode":
		return s.OpenCodeLoginImport(ctx, login)
	default:
		return fmt.Errorf("%w: %q does not support login file import", ErrInvalid, provider)
	}
}

func writeLoginFile(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return repository.AtomicWriteFile(path, data, 0600)
}

func validGrokLogin(data []byte) bool {
	var entries map[string]struct {
		Key string `json:"key"`
	}
	if json.Unmarshal(data, &entries) != nil {
		return false
	}
	for _, entry := range entries {
		if strings.TrimSpace(entry.Key) != "" {
			return true
		}
	}
	return false
}

func (s *Service) importClaudeLogin(data []byte) error {
	var login struct {
		OAuth struct {
			AccessToken  string `json:"accessToken"`
			RefreshToken string `json:"refreshToken"`
		} `json:"claudeAiOauth"`
	}
	if json.Unmarshal(data, &login) != nil || strings.TrimSpace(login.OAuth.AccessToken) == "" ||
		strings.TrimSpace(login.OAuth.RefreshToken) == "" {
		return fmt.Errorf("%w: .credentials.json does not contain a Claude Code OAuth login", ErrInvalid)
	}
	const provider = "claude"
	entry, _ := catalog.FindAccountEntry(provider)
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.records[provider]
	for _, account := range next.Accounts {
		existing, err := readLoginFile(filepath.Join(s.profilePath(provider, account.ID), entry.LoginImportFile))
		if err == nil && string(existing) == string(data) {
			return nil
		}
	}
	id := uuid.NewString()
	dir := s.profilePath(provider, id)
	if err := writeLoginFile(filepath.Join(dir, entry.LoginImportFile), data); err != nil {
		return errors.Join(err, os.RemoveAll(dir))
	}
	if err := writeLoginFile(filepath.Join(dir, ".claude.json"), []byte("{\"hasCompletedOnboarding\":true}\n")); err != nil {
		return errors.Join(err, os.RemoveAll(dir))
	}
	next.Accounts = append(next.Accounts, model.AIProviderSavedAccount{ID: id, Name: "Claude " + id[:8]})
	next.Revision++
	if err := s.saveRecord(provider, next); err != nil {
		return errors.Join(err, os.RemoveAll(dir))
	}
	return nil
}
