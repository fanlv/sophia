package repository

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
)

type ProjectConventionDirectoryRepo struct {
	file       string
	legacyFile string
	mu         sync.Mutex
}

func NewProjectConventionDirectoryRepo() (*ProjectConventionDirectoryRepo, error) {
	config, err := path.SophiaConfigDir()
	if err != nil {
		return nil, err
	}
	state, err := path.SophiaStateDir()
	if err != nil {
		return nil, err
	}
	return &ProjectConventionDirectoryRepo{
		file:       filepath.Join(config, "project-convention-directories.json"),
		legacyFile: filepath.Join(state, "project-convention-links.json"),
	}, nil
}

func (r *ProjectConventionDirectoryRepo) List() ([]model.ProjectConventionDirectory, error) {
	directories, err := readJSONFile[[]model.ProjectConventionDirectory](r.file)
	if err == nil {
		return *directories, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	// Keep existing directory selections available until the catalog is first saved.
	type legacyLink struct {
		model.ProjectConventionDirectory
		Directory string `json:"directory"`
	}
	links, err := readJSONFile[[]legacyLink](r.legacyFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	result := make([]model.ProjectConventionDirectory, 0, len(*links))
	for _, link := range *links {
		dir := link.ProjectConventionDirectory
		if dir.Path == "" {
			dir.Path = link.Directory
		}
		if !filepath.IsAbs(dir.Path) {
			continue
		}
		dir.Path = filepath.Clean(dir.Path)
		dir.EnvironmentID = model.ExecutionEnvironmentID(dir.EnvironmentID)
		if !slices.Contains(result, dir) {
			result = append(result, dir)
		}
	}
	return result, nil
}

func (r *ProjectConventionDirectoryRepo) Set(dir model.ProjectConventionDirectory, present bool) ([]model.ProjectConventionDirectory, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	directories, err := r.List()
	if err != nil {
		return nil, err
	}
	index := slices.Index(directories, dir)
	if present == (index >= 0) {
		return directories, nil
	}
	if present {
		directories = append(directories, dir)
	} else {
		directories = slices.Delete(directories, index, index+1)
	}
	if err := writeJSONFile(r.file, directories, 0o600); err != nil {
		return nil, err
	}
	return directories, nil
}
