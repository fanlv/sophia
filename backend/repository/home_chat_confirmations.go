package repository

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	typepath "github.com/fanlv/sophia/backend/types/path"
)

type HomeChatConfirmationsRepo struct {
	dir   string
	locks lockShard
}

func NewHomeChatConfirmationsRepo() (*HomeChatConfirmationsRepo, error) {
	dir, err := typepath.SophiaDataDir()
	if err != nil {
		return nil, err
	}
	return &HomeChatConfirmationsRepo{dir: filepath.Join(dir, "home-chat-confirmations")}, nil
}

func (r *HomeChatConfirmationsRepo) file(userID string) (string, error) {
	if err := validateID(userID); err != nil {
		return "", fmt.Errorf("invalid user ID: %w", err)
	}
	return filepath.Join(r.dir, userID+".json"), nil
}

func (r *HomeChatConfirmationsRepo) List(userID string) (map[string]int64, error) {
	file, err := r.file(userID)
	if err != nil {
		return nil, err
	}
	versions, err := readJSONFile[map[string]int64](file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return *versions, nil
}

func (r *HomeChatConfirmationsRepo) Confirm(userID, jobID string, version int64) error {
	file, err := r.file(userID)
	if err != nil {
		return err
	}
	mu := r.locks.lockFor(userID)
	mu.Lock()
	defer mu.Unlock()

	versions, err := r.List(userID)
	if err != nil || version <= versions[jobID] {
		return err
	}
	if versions == nil {
		versions = make(map[string]int64)
	}
	versions[jobID] = version
	return writeJSONFile(file, versions, 0o600)
}

func (r *HomeChatConfirmationsRepo) DeleteUserData(userID string) error {
	file, err := r.file(userID)
	if err != nil {
		return err
	}
	mu := r.locks.lockFor(userID)
	mu.Lock()
	defer mu.Unlock()

	err = os.Remove(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
