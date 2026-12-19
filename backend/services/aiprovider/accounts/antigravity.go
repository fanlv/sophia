package accounts

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

const agyFileTokenStorage = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"

func supportsAgyFileAccounts(env map[string]string) bool {
	value := effectiveValue(env, agyFileTokenStorage)
	return value == "1" || strings.EqualFold(value, "true")
}

func agyLoginFile(env map[string]string) (string, error) {
	root, err := envDirectory(env, "GEMINI_CLI_HOME", ".gemini")
	if err != nil {
		return "", err
	}
	return filepath.Join(root, "antigravity-cli", "antigravity-oauth-token"), nil
}

func readAgyLogin(env map[string]string) ([]byte, error) {
	path, err := agyLoginFile(env)
	if err != nil {
		return nil, err
	}
	return readAgyLoginAt(path)
}

func readAgyLoginAt(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return nil, fmt.Errorf("Antigravity sign-in file %q must be a regular file under 1 MiB", path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if agyLoginIdentity(raw) == "" {
		return nil, fmt.Errorf("Antigravity sign-in file %q has no usable OAuth login", path)
	}
	return raw, nil
}

func agyLoginIdentity(raw []byte) string {
	var login struct {
		Token struct {
			RefreshToken string `json:"refresh_token"`
			AccessToken  string `json:"access_token"`
		} `json:"token"`
	}
	if json.Unmarshal(raw, &login) != nil {
		return ""
	}
	if login.Token.RefreshToken != "" {
		return login.Token.RefreshToken
	}
	return login.Token.AccessToken
}

func activeAgyAccount(state record, raw []byte) string {
	identity := agyLoginIdentity(raw)
	if identity == "" {
		return ""
	}
	if agyLoginIdentity(state.SharedLogins[state.ActiveID]) == identity {
		return state.ActiveID
	}
	for _, account := range state.Accounts {
		if agyLoginIdentity(state.SharedLogins[account.ID]) == identity {
			return account.ID
		}
	}
	return ""
}

func mutateAgyAccount(next *record, env map[string]string, req model.AIProviderAccountMutation) (func() error, error) {
	if !supportsAgyFileAccounts(env) {
		return nil, fmt.Errorf("%w: Antigravity saved accounts require the agy CLI's file credential mode on this server", ErrInvalid)
	}
	path, err := agyLoginFile(env)
	if err != nil {
		return nil, err
	}
	raw, err := readAgyLoginAt(path)
	if err != nil {
		return nil, err
	}
	current := activeAgyAccount(*next, raw)
	index := slices.IndexFunc(next.Accounts, func(account model.AIProviderSavedAccount) bool {
		return account.ID == req.AccountID && len(next.SharedLogins[account.ID]) > 0
	})
	if index < 0 && req.Action != "add" && !(req.Action == "select" && req.AccountID == "") {
		return nil, fmt.Errorf("%w: Antigravity account %q could not be found", ErrInvalid, req.AccountID)
	}
	name := strings.TrimSpace(req.Name)
	if (req.Action == "add" || req.Action == "rename") && name == "" {
		return nil, fmt.Errorf("%w: enter an account name", ErrInvalid)
	}

	next.SharedLogins = maps.Clone(next.SharedLogins)
	if next.SharedLogins == nil {
		next.SharedLogins = make(map[string]json.RawMessage)
	}
	switch req.Action {
	case "add":
		if len(raw) == 0 {
			return nil, fmt.Errorf("%w: sign in to the agy CLI on the server first", ErrInvalid)
		}
		if current != "" {
			return nil, fmt.Errorf("%w: the current agy login is already saved", ErrInvalid)
		}
		id := uuid.NewString()
		next.Accounts = append(next.Accounts, model.AIProviderSavedAccount{ID: id, Name: name})
		next.SharedLogins[id], next.ActiveID = raw, id
		if agyLoginIdentity(next.DefaultLogin) == agyLoginIdentity(raw) {
			next.DefaultLogin = nil
		}
	case "rename":
		next.Accounts[index].Name = name
	case "delete":
		if req.AccountID == next.ActiveID {
			next.ActiveID = ""
		}
		next.Accounts = slices.Delete(next.Accounts, index, index+1)
		delete(next.SharedLogins, req.AccountID)
	case "select":
		target := next.SharedLogins[req.AccountID]
		if req.AccountID == "" {
			target = next.DefaultLogin
		}
		if len(target) == 0 {
			return nil, fmt.Errorf("%w: no previous agy login has been saved", ErrInvalid)
		}
		if current != "" {
			next.SharedLogins[current] = raw
		} else if len(raw) > 0 {
			next.DefaultLogin = raw
		}
		now, err := readAgyLoginAt(path)
		if err != nil || !bytes.Equal(now, raw) {
			return nil, errors.Join(fmt.Errorf("%w: agy credentials changed while preparing the switch", ErrConflict), err)
		}
		if err := writeAgyLogin(path, target); err != nil {
			return nil, err
		}
		next.ActiveID = req.AccountID
		return func() error {
			latest, err := readAgyLoginAt(path)
			if err != nil || !bytes.Equal(latest, target) {
				return errors.Join(fmt.Errorf("%w: the live agy login changed before rollback", ErrConflict), err)
			}
			return writeAgyLogin(path, raw)
		}, nil
	}
	return nil, nil
}

func writeAgyLogin(path string, raw []byte) error {
	if len(raw) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("clear shared agy login: %w", err)
		}
		return nil
	}
	return repository.AtomicWriteFile(path, raw, 0600)
}
