package repository

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"github.com/fanlv/sophia/backend/types/model"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

type SessionFavoritesRepo struct {
	dir   string
	locks lockShard
}

func NewSessionFavoritesRepo() (*SessionFavoritesRepo, error) {
	dir, err := typepath.SophiaDataDir()
	if err != nil {
		return nil, err
	}
	return &SessionFavoritesRepo{dir: filepath.Join(dir, "session-favorites")}, nil
}

func (r *SessionFavoritesRepo) file(userID string) (string, error) {
	if err := validateID(userID); err != nil {
		return "", fmt.Errorf("invalid user ID: %w", err)
	}
	return filepath.Join(r.dir, userID+".json"), nil
}

func readSessionFavorites(file string) ([]model.SessionFavoriteRef, error) {
	favorites, err := readJSONFile[[]model.SessionFavoriteRef](file)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return *favorites, nil
}

func (r *SessionFavoritesRepo) List(userID string) ([]model.SessionFavoriteRef, error) {
	file, err := r.file(userID)
	if err != nil {
		return nil, err
	}
	return readSessionFavorites(file)
}

func (r *SessionFavoritesRepo) Set(userID string, ref model.SessionFavoriteRef, favorite bool) ([]model.SessionFavoriteRef, error) {
	file, err := r.file(userID)
	if err != nil {
		return nil, err
	}
	mu := r.locks.lockFor(userID)
	mu.Lock()
	defer mu.Unlock()

	favorites, err := readSessionFavorites(file)
	if err != nil {
		return nil, err
	}
	index := slices.Index(favorites, ref)
	if favorite == (index >= 0) {
		return favorites, nil
	}
	if favorite {
		favorites = slices.Insert(favorites, 0, ref)
	} else {
		favorites = slices.Delete(favorites, index, index+1)
	}
	if err := writeJSONFile(file, favorites, 0o600); err != nil {
		return nil, err
	}
	return favorites, nil
}

func (r *SessionFavoritesRepo) DeleteUserData(userID string) error {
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
