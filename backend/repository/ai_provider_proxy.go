package repository

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/path"
)

// AIProviderProxyState is private to the backend. The settings API uses the
// redacted status types in model instead of serializing this state.
type AIProviderProxyState struct {
	Version         string                                            `json:"version,omitempty"`
	Port            int                                               `json:"port,omitempty"`
	Enabled         bool                                              `json:"enabled,omitempty"`
	ExternalAddress string                                            `json:"external_address,omitempty"`
	ExternalEnabled bool                                              `json:"external_enabled,omitempty"`
	Selection       *AIProviderProxySelection                         `json:"selection,omitempty"`
	Subscriptions   []AIProviderProxySubscription                     `json:"subscriptions,omitempty"`
	Routing         map[string]map[model.ProxyPurpose]model.ProxyMode `json:"routing,omitempty"`
	RoutingMigrated bool                                              `json:"routing_migrated,omitempty"`
}

type AIProviderProxySelection struct {
	SubscriptionID string              `json:"subscription_id"`
	Node           AIProviderProxyNode `json:"node"`
}

type AIProviderProxySubscription struct {
	ID        string                                  `json:"id"`
	Name      string                                  `json:"name"`
	URL       string                                  `json:"url"`
	UpdatedAt time.Time                               `json:"updated_at"`
	Quota     *model.AIProviderProxySubscriptionQuota `json:"quota,omitempty"`
	Nodes     []AIProviderProxyNode                   `json:"nodes"`
	Issues    []string                                `json:"issues,omitempty"`
	Changes   model.AIProviderProxyChanges            `json:"changes"`
	Error     string                                  `json:"error,omitempty"`
}

type AIProviderProxyNode struct {
	ID       string                     `json:"id"`
	Name     string                     `json:"name"`
	Revision string                     `json:"revision"`
	Options  map[string]any             `json:"options"`
	Test     *model.AIProviderProxyTest `json:"test,omitempty"`
}

type AIProviderProxyRepo struct {
	Dir string
}

func NewAIProviderProxyRepo() (AIProviderProxyRepo, error) {
	root, err := path.SophiaSecretsDir()
	if err != nil {
		return AIProviderProxyRepo{}, err
	}
	dir := filepath.Join(root, "ai-provider-proxy")
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		// An existing installation can have the proxy binary, process state,
		// and subscriptions in this directory.
		legacy := filepath.Join(root, "agent-proxy")
		if _, err := os.Stat(legacy); err == nil {
			dir = legacy
		} else if !errors.Is(err, os.ErrNotExist) {
			return AIProviderProxyRepo{}, fmt.Errorf("check existing proxy directory: %w", err)
		}
	} else if err != nil {
		return AIProviderProxyRepo{}, fmt.Errorf("check proxy directory: %w", err)
	}
	return AIProviderProxyRepo{Dir: dir}, nil
}

func (r AIProviderProxyRepo) Prepare() error {
	if err := os.MkdirAll(r.Dir, 0700); err != nil {
		return fmt.Errorf("create private proxy directory: %w", err)
	}
	return os.Chmod(r.Dir, 0700)
}

func (r AIProviderProxyRepo) Load(migrateLegacy bool) (AIProviderProxyState, error) {
	data, err := os.ReadFile(filepath.Join(r.Dir, "settings.json"))
	if errors.Is(err, os.ErrNotExist) {
		return AIProviderProxyState{}, nil
	}
	if err != nil {
		return AIProviderProxyState{}, fmt.Errorf("read proxy settings: %w", err)
	}
	var stored struct {
		AIProviderProxyState
		Source   string          `json:"source"`
		WarpPort json.RawMessage `json:"warp_port"`
	}
	if err := json.Unmarshal(data, &stored); err != nil {
		// Unmarshal errors can include unexpected values from credential fields.
		return AIProviderProxyState{}, errors.New("proxy settings contain invalid JSON or an invalid field")
	}
	state := stored.AIProviderProxyState
	if stored.Source == "warp" {
		// Enabled referred to the removed proxy. A saved Mihomo node can be started explicitly.
		state.Enabled = false
	}
	if migrateLegacy && (stored.Source == "warp" || stored.WarpPort != nil) {
		if err := r.Save(state); err != nil {
			return state, fmt.Errorf("remove retired proxy settings: %w", err)
		}
	}
	return state, nil
}

func (r AIProviderProxyRepo) Save(state AIProviderProxyState) error {
	if err := r.Prepare(); err != nil {
		return err
	}
	data, err := json.Marshal(state)
	if err != nil {
		return fmt.Errorf("encode proxy settings: %w", err)
	}
	return AtomicWriteFile(filepath.Join(r.Dir, "settings.json"), data, 0600)
}
