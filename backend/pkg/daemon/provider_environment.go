package daemon

import (
	"maps"
	"slices"

	"github.com/fanlv/sophia/backend/repository"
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

func (s *providerState) saveEnvironmentSettings(id string, update func([]model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error), bound *bool) (model.AIProviderEnvSaveResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := model.AIProviderEnvSaveResponse{Version: s.generation[id]}
	if bound != nil {
		changed, err := s.proxy.SetProviderProxy(id, *bound)
		if changed {
			s.generation[id]++
			result.Version = s.generation[id]
			result.Changed = true
		}
		return result, err
	}
	current := s.config[id]
	next := current
	currentEntries := providerEnvEntries(current)
	nextEntries, err := update(currentEntries)
	if err != nil {
		return model.AIProviderEnvSaveResponse{}, invalidProviderRequest(err)
	}
	next.EnvironmentEntries, next.Environment, next.Proxy = nextEntries, nil, ""
	if slices.Equal(currentEntries, nextEntries) {
		return result, nil
	}
	if err := s.persistProviderConfigLocked(id, next); err != nil {
		return result, err
	}
	result.Changed = !maps.Equal(model.EnabledACPEnvVars(currentEntries), model.EnabledACPEnvVars(nextEntries))
	if result.Changed {
		s.generation[id]++
		result.Version = s.generation[id]
	}
	return result, nil
}
