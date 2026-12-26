package repository

import (
	"errors"
	"os"
)

type DaemonProviderConfig struct {
	ManagedProxy bool              `json:"managedProxy,omitempty"`
	Proxy        string            `json:"proxy,omitempty"`
	Environment  map[string]string `json:"environment,omitempty"`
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
