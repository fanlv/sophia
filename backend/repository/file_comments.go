package repository

import (
	"errors"
	"os"
	"path/filepath"
	"sync"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
)

type FileCommentsRepo struct {
	mu       sync.Mutex
	filePath string
}

func NewFileCommentsRepo() (*FileCommentsRepo, error) {
	dir, err := path.FileCommentsDir()
	if err != nil {
		return nil, err
	}
	return &FileCommentsRepo{filePath: filepath.Join(dir, "comments.json")}, nil
}

func (r *FileCommentsRepo) List(filePath string) ([]model.FileComment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	files, err := r.read()
	return files[filePath], err
}

func (r *FileCommentsRepo) ClearAuthor(userID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	files, err := r.read()
	if err != nil {
		return err
	}
	changed := false
	for _, comments := range files {
		for i := range comments {
			if comments[i].AuthorID == userID {
				comments[i].AuthorID = ""
				comments[i].AuthorName = ""
				changed = true
			}
		}
	}
	if !changed {
		return nil
	}
	return writeJSONFile(r.filePath, files, 0600)
}

func (r *FileCommentsRepo) Update(filePath string, change func([]model.FileComment) ([]model.FileComment, bool, error)) ([]model.FileComment, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	files, err := r.read()
	if err != nil {
		return nil, err
	}
	comments, changed, err := change(files[filePath])
	if err != nil || !changed {
		return comments, err
	}
	if len(comments) == 0 {
		delete(files, filePath)
	} else {
		files[filePath] = comments
	}
	if err := writeJSONFile(r.filePath, files, 0600); err != nil {
		return nil, err
	}
	return comments, nil
}

func (r *FileCommentsRepo) read() (map[string][]model.FileComment, error) {
	files, err := readJSONFile[map[string][]model.FileComment](r.filePath)
	if errors.Is(err, os.ErrNotExist) || (err == nil && *files == nil) {
		return make(map[string][]model.FileComment), nil
	}
	if err != nil {
		return nil, err
	}
	return *files, nil
}
