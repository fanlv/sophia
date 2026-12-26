package daemon

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/types/model"
)

// providerEnvEntries projects legacy settings into the ordered editor. A legacy
// proxy URL takes precedence over the six manual proxy keys it used to override.
func providerEnvEntries(config repository.DaemonProviderConfig) []model.ACPEnvVarEntry {
	entries := config.EnvironmentEntries
	if len(config.Environment) > 0 && entries == nil {
		entries = make([]model.ACPEnvVarEntry, 0, len(config.Environment))
		for _, key := range slices.Sorted(maps.Keys(config.Environment)) {
			entries = append(entries, model.ACPEnvVarEntry{Key: key, Value: config.Environment[key], Enabled: true})
		}
	}
	if config.Proxy == "" {
		return entries
	}
	entries = slices.Clone(entries)
	for _, key := range []string{"http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"} {
		entry := model.ACPEnvVarEntry{Key: key, Value: config.Proxy, Enabled: true}
		if index := slices.IndexFunc(entries, func(item model.ACPEnvVarEntry) bool { return item.Key == key }); index >= 0 {
			entries[index] = entry
		} else {
			entries = append(entries, entry)
		}
	}
	return entries
}

func (s *providerState) environmentSettings() model.AIProviderEnvironmentSettingsResponse {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var response model.AIProviderEnvironmentSettingsResponse
	response.Settings.ACPEnvVars = make(map[string][]model.ACPEnvVarEntry, len(s.config))
	for id, config := range s.config {
		if entries := providerEnvEntries(config); len(entries) > 0 {
			response.Settings.ACPEnvVars[id] = entries
		}
	}
	return response
}

func (s *providerState) proxyBinding(id string) model.AIProviderProxyBinding {
	s.mu.RLock()
	config := s.config[id]
	s.mu.RUnlock()
	binding := model.AIProviderProxyBinding{AIProviderProxySummary: s.proxy.Summary(), Bound: config.ManagedProxy}
	if binding.Bound {
		bypass := aiproviderproxy.BypassList(model.EnabledACPEnvVars(providerEnvEntries(config)))
		binding.BypassAll = slices.Contains(strings.Split(bypass, ","), "*")
	}
	return binding
}

func (s *providerState) saveEnvironmentSettings(id string, entries []model.ACPEnvVarEntry, bound *bool) (model.AIProviderEnvSaveResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.config[id]
	next := current
	currentEntries := providerEnvEntries(current)
	nextEntries := currentEntries
	if bound != nil {
		if *bound && !current.ManagedProxy {
			if summary := s.proxy.Summary(); summary.Status != "ready" {
				message := "start the Sophia proxy before applying it to an AI Provider"
				if summary.Error != "" {
					message += ": " + summary.Error
				}
				return model.AIProviderEnvSaveResponse{}, fmt.Errorf("%w: %s", ErrFileConflict, message)
			}
		}
		next.ManagedProxy = *bound
	} else {
		nextEntries = model.NormalizeACPEnvEntries(entries)
		for _, entry := range nextEntries {
			if strings.ContainsAny(entry.Key, "=\x00") || strings.ContainsRune(entry.Value, 0) {
				return model.AIProviderEnvSaveResponse{}, invalidProviderRequest(fmt.Errorf("invalid Provider environment variable %q", entry.Key))
			}
		}
		next.EnvironmentEntries, next.Environment, next.Proxy = nextEntries, nil, ""
	}
	result := model.AIProviderEnvSaveResponse{Version: s.generation[id]}
	proxyChanged := current.ManagedProxy != next.ManagedProxy
	if !proxyChanged && slices.Equal(currentEntries, nextEntries) {
		return result, nil
	}
	if err := s.persistProviderConfigLocked(id, next); err != nil {
		return result, err
	}
	result.Changed = proxyChanged || !maps.Equal(model.EnabledACPEnvVars(currentEntries), model.EnabledACPEnvVars(nextEntries))
	if result.Changed {
		s.generation[id]++
		result.Version = s.generation[id]
	}
	return result, nil
}
