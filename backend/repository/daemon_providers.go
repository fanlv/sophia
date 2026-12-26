package repository

import (
	"errors"
	"os"

	"github.com/fanlv/sophia/backend/types/model"
)

type DaemonProviderConfig struct {
	ManagedProxy       bool                   `json:"managedProxy,omitempty"`
	EnvironmentEntries []model.ACPEnvVarEntry `json:"environmentEntries,omitempty"`

	// Older daemon clients stored enabled variables and a proxy URL separately.
	Environment map[string]string `json:"environment,omitempty"`
	Proxy       string            `json:"proxy,omitempty"`
}

func ReadDaemonProviderConfig(path string) (map[string]DaemonProviderConfig, error) {
	result, err := readJSONFile[map[string]DaemonProviderConfig](path)
	if errors.Is(err, os.ErrNotExist) {
		return make(map[string]DaemonProviderConfig), nil
	}
	if err != nil {
		return nil, err
	}
	if *result == nil {
		return make(map[string]DaemonProviderConfig), nil
	}
	return *result, nil
}

func WriteDaemonProviderConfig(path string, value map[string]DaemonProviderConfig) error {
	return writeJSONFile(path, value, 0600)
}
