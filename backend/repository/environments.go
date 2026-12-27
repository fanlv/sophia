package repository

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
)

type EnvironmentRecord struct {
	model.ExecutionEnvironment
	CredentialDigest [32]byte                          `json:"credentialDigest"`
	Grants           map[string][]string               `json:"grants,omitempty"`
	RecentDirs       []string                          `json:"recentDirs,omitempty"`
	Events           []model.ExecutionEnvironmentEvent `json:"events,omitempty"`
	CleanupJobs      []string                          `json:"cleanupJobs,omitempty"`
}

type EnvironmentState struct {
	Installation string                       `json:"installation"`
	LocalIcon    string                       `json:"localIcon,omitempty"`
	Records      map[string]EnvironmentRecord `json:"records"`
}

type EnvironmentRepo struct {
	file string
}

func NewEnvironmentRepo() (*EnvironmentRepo, error) {
	dir, err := path.SophiaStateDir()
	if err != nil {
		return nil, err
	}
	return &EnvironmentRepo{file: filepath.Join(dir, "execution-environments.json")}, nil
}

func (r *EnvironmentRepo) Load() (*EnvironmentState, error) {
	state, err := readJSONFile[EnvironmentState](r.file)
	if errors.Is(err, os.ErrNotExist) {
		return &EnvironmentState{Records: make(map[string]EnvironmentRecord)}, nil
	}
	return state, err
}

func (r *EnvironmentRepo) Save(state *EnvironmentState) error {
	return writeJSONFile(r.file, state, 0600)
}
