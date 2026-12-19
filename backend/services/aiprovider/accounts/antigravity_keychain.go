package accounts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

type agyKeychain struct {
	read  func(context.Context, string) ([]byte, error)
	write func(context.Context, string, []byte) error
}

func agyLoginDigest(raw []byte) string {
	token := agyLoginIdentity(raw)
	if token == "" {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
}

func activeAgyKeychainAccount(state record, raw []byte) string {
	digest := agyLoginDigest(raw)
	if digest == "" {
		return ""
	}
	for _, account := range state.Accounts {
		if state.KeychainLogins[account.ID] == digest {
			return account.ID
		}
	}
	return ""
}

func mutateAgyKeychainAccount(ctx context.Context, keychain *agyKeychain, next *record, req model.AIProviderAccountMutation) (func() error, error) {
	next.KeychainLogins = maps.Clone(next.KeychainLogins)
	if next.KeychainLogins == nil {
		next.KeychainLogins = make(map[string]string)
	}
	name := strings.TrimSpace(req.Name)
	if (req.Action == "add" || req.Action == "rename") && name == "" {
		return nil, fmt.Errorf("%w: enter an account name", ErrInvalid)
	}
	index := slices.IndexFunc(next.Accounts, func(account model.AIProviderSavedAccount) bool {
		return account.ID == req.AccountID && next.KeychainLogins[account.ID] != ""
	})
	if index < 0 && req.Action != "add" && !(req.Action == "select" && req.AccountID == "") {
		return nil, fmt.Errorf("%w: Antigravity Keychain account %q could not be found", ErrInvalid, req.AccountID)
	}

	// Register compensating writes for every change made before the accounts
	// file is committed. A cancelled HTTP request cannot cancel the rollback.
	var undo []func(context.Context) error
	rollback := func() error {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		var result error
		for _, step := range slices.Backward(undo) {
			result = errors.Join(result, step(cleanupCtx))
		}
		return result
	}
	replace := func(id string, before, after []byte) error {
		latest, err := keychain.read(ctx, id)
		if err != nil {
			return err
		}
		if !bytes.Equal(latest, before) {
			return fmt.Errorf("%w: Antigravity login changed before saving", ErrConflict)
		}
		undo = append(undo, func(ctx context.Context) error {
			latest, err := keychain.read(ctx, id)
			if err != nil {
				return err
			}
			if bytes.Equal(latest, before) {
				return nil
			}
			if !bytes.Equal(latest, after) {
				return fmt.Errorf("%w: Antigravity login changed before rollback", ErrConflict)
			}
			return keychain.write(ctx, id, before)
		})
		return keychain.write(ctx, id, after)
	}

	switch req.Action {
	case "rename":
		next.Accounts[index].Name = name
	case "delete":
		old, err := keychain.read(ctx, req.AccountID)
		if err != nil {
			return nil, err
		}
		if err := replace(req.AccountID, old, nil); err != nil {
			return nil, errors.Join(err, rollback())
		}
		delete(next.KeychainLogins, req.AccountID)
		next.Accounts = slices.Delete(next.Accounts, index, index+1)
	case "add":
		raw, err := keychain.read(ctx, "")
		if err != nil {
			return nil, err
		}
		digest := agyLoginDigest(raw)
		if digest == "" {
			return nil, fmt.Errorf("%w: sign in to the agy CLI on the server first", ErrInvalid)
		}
		if activeAgyKeychainAccount(*next, raw) != "" {
			return nil, fmt.Errorf("%w: the current agy login is already saved", ErrInvalid)
		}
		id := uuid.NewString()
		if err := replace(id, nil, raw); err != nil {
			return nil, errors.Join(err, rollback())
		}
		if next.KeychainDefaultID != "" {
			previous, err := keychain.read(ctx, next.KeychainDefaultID)
			if err != nil {
				return nil, errors.Join(err, rollback())
			}
			if agyLoginDigest(previous) == digest {
				if err := replace(next.KeychainDefaultID, previous, nil); err != nil {
					return nil, errors.Join(err, rollback())
				}
				next.KeychainDefaultID = ""
			}
		}
		next.Accounts = append(next.Accounts, model.AIProviderSavedAccount{ID: id, Name: name})
		next.KeychainLogins[id] = digest
	case "select":
		targetID := req.AccountID
		if targetID == "" {
			targetID = next.KeychainDefaultID
		}
		if targetID == "" {
			return nil, fmt.Errorf("%w: no previous agy login has been saved", ErrInvalid)
		}
		target, err := keychain.read(ctx, targetID)
		if err != nil {
			return nil, err
		}
		if agyLoginDigest(target) == "" {
			return nil, fmt.Errorf("%w: the saved agy login is missing or invalid", ErrInvalid)
		}
		raw, err := keychain.read(ctx, "")
		if err != nil {
			return nil, err
		}
		if current := activeAgyKeychainAccount(*next, raw); current != "" {
			backup, err := keychain.read(ctx, current)
			if err != nil {
				return nil, err
			}
			if !bytes.Equal(backup, raw) {
				if err := replace(current, backup, raw); err != nil {
					return nil, errors.Join(err, rollback())
				}
			}
		} else if agyLoginDigest(raw) != "" {
			if next.KeychainDefaultID == "" {
				next.KeychainDefaultID = uuid.NewString()
			}
			before, err := keychain.read(ctx, next.KeychainDefaultID)
			if err != nil {
				return nil, errors.Join(err, rollback())
			}
			if err := replace(next.KeychainDefaultID, before, raw); err != nil {
				return nil, errors.Join(err, rollback())
			}
		}
		if !bytes.Equal(raw, target) {
			if err := replace("", raw, target); err != nil {
				return nil, errors.Join(err, rollback())
			}
		}
	}
	return rollback, nil
}
