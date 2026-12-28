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

var ErrProjectConventionOrderChanged = errors.New("the project convention directory list has changed. Reload it and try again")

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
	order, groups := groupProjectConventionDirectories(directories)
	group := groups[dir.EnvironmentID]
	index := slices.Index(group, dir)
	if present == (index >= 0) {
		return directories, nil
	}
	if present {
		if len(group) == 0 {
			order = append(order, dir.EnvironmentID)
		}
		groups[dir.EnvironmentID] = append(group, dir)
	} else {
		groups[dir.EnvironmentID] = slices.Delete(group, index, index+1)
	}
	return r.save(order, groups)
}

func (r *ProjectConventionDirectoryRepo) Move(entry, anchor model.ProjectConventionDirectory, after bool) ([]model.ProjectConventionDirectory, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	directories, err := r.List()
	if err != nil {
		return nil, err
	}
	order, groups := groupProjectConventionDirectories(directories)
	if entry.Path == "" {
		order, err = moveProjectConventionEntry(order, entry.EnvironmentID, anchor.EnvironmentID, after)
	} else {
		groups[entry.EnvironmentID], err = moveProjectConventionEntry(groups[entry.EnvironmentID], entry, anchor, after)
	}
	if err != nil {
		return nil, err
	}
	return r.save(order, groups)
}

func groupProjectConventionDirectories(directories []model.ProjectConventionDirectory) ([]string, map[string][]model.ProjectConventionDirectory) {
	var order []string
	groups := make(map[string][]model.ProjectConventionDirectory)
	for _, dir := range directories {
		if _, exists := groups[dir.EnvironmentID]; !exists {
			order = append(order, dir.EnvironmentID)
		}
		groups[dir.EnvironmentID] = append(groups[dir.EnvironmentID], dir)
	}
	return order, groups
}

func moveProjectConventionEntry[T comparable](entries []T, entry, anchor T, after bool) ([]T, error) {
	from, to := slices.Index(entries, entry), slices.Index(entries, anchor)
	if from < 0 || to < 0 {
		return nil, ErrProjectConventionOrderChanged
	}
	if after {
		to++
	}
	if from < to {
		to--
	}
	return slices.Insert(slices.Delete(entries, from, from+1), to, entry), nil
}

func (r *ProjectConventionDirectoryRepo) save(order []string, groups map[string][]model.ProjectConventionDirectory) ([]model.ProjectConventionDirectory, error) {
	directories := make([]model.ProjectConventionDirectory, 0)
	for _, environmentID := range order {
		directories = append(directories, groups[environmentID]...)
	}
	if err := writeJSONFile(r.file, directories, 0o600); err != nil {
		return nil, err
	}
	return directories, nil
}
