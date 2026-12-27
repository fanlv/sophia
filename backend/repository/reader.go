package repository

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/fanlv/sophia/backend/types/model"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

type ReaderState struct {
	Roots      []model.ReaderRoot               `json:"roots"`
	OpenedDirs []string                         `json:"openedDirs"` // nil until initialized by a client
	Comments   map[string][]model.ReaderComment `json:"comments,omitempty"`
}

type ReaderScope struct {
	UserID        string
	EnvironmentID string
}

type ReaderRepository struct{ mu sync.Mutex }

func readerUserDir(userID string) (string, error) {
	if !readerStateComponent(userID) {
		return "", fmt.Errorf("invalid Reader account identifier %q", userID)
	}
	dir, err := typepath.ReaderDataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, userID), nil
}

func readerStateComponent(name string) bool {
	return filepath.IsLocal(name) && name != "." && filepath.Base(name) == name
}

func (scope ReaderScope) file() (string, error) {
	if !readerStateComponent(scope.EnvironmentID) {
		return "", fmt.Errorf("invalid Reader environment identifier %q", scope.EnvironmentID)
	}
	dir, err := readerUserDir(scope.UserID)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, scope.EnvironmentID+".json"), nil
}

func loadReaderState(file string) (ReaderState, error) {
	var state ReaderState
	data, err := os.ReadFile(file)
	switch {
	case err == nil:
		if err := json.Unmarshal(data, &state); err != nil {
			return state, fmt.Errorf("read Reader data %q: %w", file, err)
		}
	case !errors.Is(err, os.ErrNotExist):
		return state, err
	}
	if state.Roots == nil {
		state.Roots = []model.ReaderRoot{}
	}
	if state.Comments == nil {
		state.Comments = make(map[string][]model.ReaderComment)
	}
	return state, nil
}

func (r *ReaderRepository) Load(scope ReaderScope) (ReaderState, error) {
	file, err := scope.file()
	if err != nil {
		return ReaderState{}, err
	}
	return loadReaderState(file)
}

func (r *ReaderRepository) Update(scope ReaderScope, update func(*ReaderState) error) (ReaderState, error) {
	file, err := scope.file()
	if err != nil {
		return ReaderState{}, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	state, err := loadReaderState(file)
	if err != nil {
		return state, err
	}
	if err := update(&state); err != nil {
		return state, err
	}
	data, err := json.Marshal(state)
	if err != nil {
		return state, err
	}
	return state, AtomicWriteFile(file, data, 0600)
}

func (r *ReaderRepository) DeleteUserData(userID string) error {
	dir, err := readerUserDir(userID)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return os.RemoveAll(dir)
}
