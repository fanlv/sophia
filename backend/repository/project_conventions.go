package repository

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
)

type ProjectConventions struct {
	contentFile string
	linksFile   string
}

func NewProjectConventions() (*ProjectConventions, error) {
	config, err := path.SophiaConfigDir()
	if err != nil {
		return nil, err
	}
	state, err := path.SophiaStateDir()
	if err != nil {
		return nil, err
	}
	return &ProjectConventions{
		contentFile: filepath.Join(config, "project-conventions.json"),
		linksFile:   filepath.Join(state, "project-convention-links.json"),
	}, nil
}

func (r *ProjectConventions) Documents() ([]model.ProjectConvention, error) {
	docs, err := readJSONFile[[]model.ProjectConvention](r.contentFile)
	if errors.Is(err, os.ErrNotExist) {
		return []model.ProjectConvention{}, nil
	}
	if err != nil {
		return nil, err
	}
	return *docs, nil
}

func (r *ProjectConventions) Links() ([]model.ProjectConventionLink, error) {
	links, err := readJSONFile[[]model.ProjectConventionLink](r.linksFile)
	if errors.Is(err, os.ErrNotExist) {
		return []model.ProjectConventionLink{}, nil
	}
	if err != nil {
		return nil, err
	}
	return *links, nil
}

func (r *ProjectConventions) SaveDocuments(docs []model.ProjectConvention) error {
	return writeJSONFile(r.contentFile, docs, 0600)
}

func (r *ProjectConventions) SaveLinks(links []model.ProjectConventionLink) error {
	return writeJSONFile(r.linksFile, links, 0600)
}
