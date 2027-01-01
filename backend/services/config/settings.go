package config

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/probe"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/types/model"
)

type SettingsService interface {
	GetSettings() (*model.Settings, error)
	SaveSettings(s *model.Settings) error
	SaveGeneralSettings(update model.GeneralSettingsUpdate) (fileLinkOrigin string, err error)
	SaveLanguage(language string) error
	SaveAgentRoles(updates model.AgentRoles) (*model.Settings, error)
	SaveACPEnvVars(aiProviderID string, entries []model.ACPEnvVarEntry) (version int64, changed bool, err error)
	PatchACPEnvVar(aiProviderID string, patch model.AIProviderEnvPatchRequest) (version int64, changed bool, err error)
	SaveACPProxyBinding(aiProviderID string, bound bool) (version int64, changed bool, err error)
	StageACPEnvVars(aiProviderID string, entries []model.ACPEnvVarEntry) (int64, error)
	RestoreACPEnvState(aiProviderID string, expectedVersion int64, entries []model.ACPEnvVarEntry, version int64) error
	ClearAIProviderSettings(aiProviderID string) error
	GetACPEnvVars(aiProviderType string) map[string]string
	GetACPEnvVersion(aiProviderType string) int64
	GetLarkConfig() (appID, appSecret string)
	GetLarkIMSenderIDs() (adminSenderID, sophiaSenderID string)

	// WeChat admin whitelist — populated via scan-to-login + first-contact
	// approval (see doc_wechat_integration.md §5.1). WeChat does not have a
	// bot identity concept comparable to Lark's sophia_sender_id, so there
	// is no matching "GetWeChatBotID" method — group chats are unsupported
	// in WeChat anyway (iLink bot_type=3 is P2P only).
	GetWeChatAdminIDs() []string
	AddWeChatAdminID(id string) error
	RemoveWeChatAdminID(id string) error
}

type settingsServiceImpl struct {
	repo              repository.SettingsRepo
	aiProviderCatalog *catalog.Service
	proxyAddress      func() string
	// settingsMu serialises read-modify-write sequences across settings editors.
	// The repo has its own RWMutex that makes each Get/Save atomic, but
	// that is not enough for compound operations.
	settingsMu sync.Mutex
}

func NewSettingsService(proxyAddress func() string) (SettingsService, error) {
	repo, err := repository.NewSettingsRepo()
	if err != nil {
		return nil, err
	}
	aiProviderCatalog, err := catalog.NewService()
	if err != nil {
		return nil, err
	}
	return &settingsServiceImpl{repo: repo, aiProviderCatalog: aiProviderCatalog, proxyAddress: proxyAddress}, nil
}

func (s *settingsServiceImpl) GetSettings() (*model.Settings, error) {
	settings, err := s.repo.Get()
	if err != nil {
		return nil, err
	}
	normalizeACPEnvVars(settings)
	return settings, nil
}

func (s *settingsServiceImpl) SaveSettings(settings *model.Settings) error {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	current, err := s.repo.Get()
	if err != nil {
		return err
	}
	if current != nil {
		// The generic settings form does not own WeChat admin-whitelist edits;
		// those go through Add/RemoveWeChatAdminID. Preserve the latest
		// whitelist here so a stale web snapshot cannot overwrite a concurrent
		// IM-triggered admin add/remove.
		settings.WeChatAdminIDs = append([]string(nil), current.WeChatAdminIDs...)
		// Language, user preferences, and the Shell hook have dedicated editors.
		settings.Language = current.Language
		settings.AvatarURL = current.AvatarURL
		settings.FileLinkOrigin = current.FileLinkOrigin
		settings.DebugHandoffPrompts = current.DebugHandoffPrompts
		settings.EndHookScript = current.EndHookScript
		settings.EndHookSkipWhenWatched = current.EndHookSkipWhenWatched
		// Role settings have a dedicated editor. Preserve the latest
		// service-side values so an old or concurrently opened general page
		// cannot overwrite them with a stale snapshot.
		settings.AgentRoles = maps.Clone(current.AgentRoles)
		settings.TitleGenerationAIProvider = current.TitleGenerationAIProvider
		settings.GroupReplyAIProvider = current.GroupReplyAIProvider
		settings.IMSessionAIProvider = current.IMSessionAIProvider
		settings.IMAgentID = current.IMAgentID
		settings.ACPEnvVars = cloneACPEnvVarMap(current.ACPEnvVars)
		settings.ACPEnvVersions = cloneInt64Map(current.ACPEnvVersions)
		settings.ACPProxyBindings = maps.Clone(current.ACPProxyBindings)
	}
	normalizeACPEnvVars(settings)
	return s.repo.Save(settings)
}

var ErrInvalidFileLinkOrigin = errors.New("file_link_origin must be an HTTP or HTTPS origin, such as https://example.com")

func normalizeFileLinkOrigin(origin string) (string, error) {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		return "", nil
	}
	parsed, err := url.Parse(origin)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery ||
		strings.Contains(origin, "#") || (parsed.EscapedPath() != "" && parsed.EscapedPath() != "/") {
		return "", ErrInvalidFileLinkOrigin
	}
	if port := parsed.Port(); port != "" {
		if _, err := strconv.ParseUint(port, 10, 16); err != nil {
			return "", ErrInvalidFileLinkOrigin
		}
	}
	return (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host}).String(), nil
}

func (s *settingsServiceImpl) SaveGeneralSettings(update model.GeneralSettingsUpdate) (string, error) {
	if update.FileLinkOrigin != nil {
		origin, err := normalizeFileLinkOrigin(*update.FileLinkOrigin)
		if err != nil {
			return "", err
		}
		update.FileLinkOrigin = &origin
	}

	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return "", err
	}
	if update.AvatarURL != nil {
		settings.AvatarURL = *update.AvatarURL
	}
	if update.EndHookScript != nil {
		settings.EndHookScript = *update.EndHookScript
	}
	if update.EndHookSkipWhenWatched != nil {
		settings.EndHookSkipWhenWatched = update.EndHookSkipWhenWatched
	}
	if update.FileLinkOrigin != nil {
		settings.FileLinkOrigin = *update.FileLinkOrigin
	}
	if update.DebugHandoffPrompts != nil {
		settings.DebugHandoffPrompts = *update.DebugHandoffPrompts
	}
	return settings.FileLinkOrigin, s.repo.Save(settings)
}

// SaveLanguage persists the interface language preference. Only the languages
// the frontend actually ships are accepted.
func (s *settingsServiceImpl) SaveLanguage(language string) error {
	normalized := strings.ToLower(strings.TrimSpace(language))
	if normalized != "zh" && normalized != "en" {
		return fmt.Errorf("unsupported language %q: supported values are \"zh\" and \"en\"", language)
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return err
	}
	settings.Language = normalized
	return s.repo.Save(settings)
}

func (s *settingsServiceImpl) validateEnvironmentAIProvider(aiProviderID string) error {
	if aiProviderID == "" {
		return fmt.Errorf("AIProviderID is required")
	}
	entry, found, err := s.findAIProvider(context.Background(), aiProviderID)
	if err != nil {
		return fmt.Errorf("validate ACP environment AIProviderID %q failed: %w", aiProviderID, err)
	}
	if !found {
		return fmt.Errorf("validate ACP environment AIProviderID %q failed: AI Provider does not exist", aiProviderID)
	}
	if entry.Lifecycle != model.AIProviderLifecycleActive {
		return fmt.Errorf("validate ACP environment AIProviderID %q failed: AI Provider lifecycle is %q, want %q", aiProviderID, entry.Lifecycle, model.AIProviderLifecycleActive)
	}
	return nil
}

func (s *settingsServiceImpl) SaveACPEnvVars(
	aiProviderID string,
	entries []model.ACPEnvVarEntry,
) (int64, bool, error) {
	return s.updateACPEnvVars(aiProviderID, func(_ []model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error) {
		return model.NormalizeACPEnvEntries(entries), nil
	})
}

func (s *settingsServiceImpl) PatchACPEnvVar(aiProviderID string, patch model.AIProviderEnvPatchRequest) (int64, bool, error) {
	return s.updateACPEnvVars(aiProviderID, patch.Apply)
}

func (s *settingsServiceImpl) updateACPEnvVars(
	aiProviderID string,
	update func([]model.ACPEnvVarEntry) ([]model.ACPEnvVarEntry, error),
) (int64, bool, error) {
	aiProviderID = strings.TrimSpace(aiProviderID)
	if err := s.validateEnvironmentAIProvider(aiProviderID); err != nil {
		return 0, false, err
	}

	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return 0, false, err
	}
	normalizeACPEnvVars(settings)
	if settings.ACPEnvVars == nil {
		settings.ACPEnvVars = make(map[string][]model.ACPEnvVarEntry)
	}
	if settings.ACPEnvVersions == nil {
		settings.ACPEnvVersions = make(map[string]int64)
	}
	current := model.NormalizeACPEnvEntries(settings.ACPEnvVars[aiProviderID])
	next, err := update(current)
	if err != nil {
		return 0, false, err
	}
	if slices.Equal(current, next) {
		return settings.ACPEnvVersions[aiProviderID], false, nil
	}
	effectiveChanged := !maps.Equal(model.EnabledACPEnvVars(current), model.EnabledACPEnvVars(next))
	if len(next) == 0 {
		delete(settings.ACPEnvVars, aiProviderID)
	} else {
		settings.ACPEnvVars[aiProviderID] = next
	}
	if effectiveChanged {
		settings.ACPEnvVersions[aiProviderID]++
	}
	if err := s.repo.Save(settings); err != nil {
		return 0, false, err
	}
	return settings.ACPEnvVersions[aiProviderID], effectiveChanged, nil
}

func (s *settingsServiceImpl) SaveACPProxyBinding(aiProviderID string, bound bool) (int64, bool, error) {
	aiProviderID = strings.TrimSpace(aiProviderID)
	if err := s.validateEnvironmentAIProvider(aiProviderID); err != nil {
		return 0, false, err
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return 0, false, err
	}
	if settings.ACPProxyBindings[aiProviderID] == bound {
		return settings.ACPEnvVersions[aiProviderID], false, nil
	}
	if bound {
		if settings.ACPProxyBindings == nil {
			settings.ACPProxyBindings = make(map[string]bool)
		}
		settings.ACPProxyBindings[aiProviderID] = true
	} else {
		delete(settings.ACPProxyBindings, aiProviderID)
	}
	if settings.ACPEnvVersions == nil {
		settings.ACPEnvVersions = make(map[string]int64)
	}
	settings.ACPEnvVersions[aiProviderID]++
	if err := s.repo.Save(settings); err != nil {
		return 0, false, err
	}
	return settings.ACPEnvVersions[aiProviderID], true, nil
}

// StageACPEnvVars persists environment settings for an identity that is being
// created or restored but is not active in the catalog yet. The management
// transaction either publishes the catalog record immediately afterwards or
// calls ClearAIProviderSettings on failure.
func (s *settingsServiceImpl) StageACPEnvVars(
	aiProviderID string,
	entries []model.ACPEnvVarEntry,
) (int64, error) {
	aiProviderID = strings.TrimSpace(aiProviderID)
	if aiProviderID == "" {
		return 0, fmt.Errorf("AIProviderID is required")
	}
	next := model.NormalizeACPEnvEntries(entries)
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return 0, err
	}
	if settings.ACPEnvVars == nil {
		settings.ACPEnvVars = make(map[string][]model.ACPEnvVarEntry)
	}
	if settings.ACPEnvVersions == nil {
		settings.ACPEnvVersions = make(map[string]int64)
	}
	if len(next) == 0 {
		delete(settings.ACPEnvVars, aiProviderID)
	} else {
		settings.ACPEnvVars[aiProviderID] = next
	}
	settings.ACPEnvVersions[aiProviderID]++
	if err := s.repo.Save(settings); err != nil {
		return 0, err
	}
	return settings.ACPEnvVersions[aiProviderID], nil
}

func (s *settingsServiceImpl) RestoreACPEnvState(
	aiProviderID string,
	expectedVersion int64,
	entries []model.ACPEnvVarEntry,
	version int64,
) error {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return err
	}
	if settings.ACPEnvVersions[aiProviderID] != expectedVersion {
		return fmt.Errorf(
			"restore AI Provider environment rejected because the configuration changed concurrently: AIProviderID=%q expectedVersion=%d currentVersion=%d",
			aiProviderID,
			expectedVersion,
			settings.ACPEnvVersions[aiProviderID],
		)
	}
	if len(entries) == 0 {
		delete(settings.ACPEnvVars, aiProviderID)
	} else {
		if settings.ACPEnvVars == nil {
			settings.ACPEnvVars = make(map[string][]model.ACPEnvVarEntry)
		}
		settings.ACPEnvVars[aiProviderID] = cloneACPEnvVarEntries(entries)
	}
	if version == 0 {
		delete(settings.ACPEnvVersions, aiProviderID)
	} else {
		settings.ACPEnvVersions[aiProviderID] = version
	}
	return s.repo.Save(settings)
}

func (s *settingsServiceImpl) ClearAIProviderSettings(aiProviderID string) error {
	aiProviderID = strings.TrimSpace(aiProviderID)
	if aiProviderID == "" {
		return fmt.Errorf("AIProviderID is required")
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return err
	}
	keys := probe.ACPAIProviderEnvLookupKeys(aiProviderID)
	if len(keys) == 0 {
		keys = []string{aiProviderID}
	}
	for _, key := range keys {
		delete(settings.ACPEnvVars, key)
		delete(settings.ACPEnvVersions, key)
		delete(settings.ACPProxyBindings, key)
	}
	if settings.TitleGenerationAIProvider != nil && settings.TitleGenerationAIProvider.AIProviderID == aiProviderID {
		settings.TitleGenerationAIProvider = nil
	}
	if settings.GroupReplyAIProvider != nil && settings.GroupReplyAIProvider.AIProviderID == aiProviderID {
		settings.GroupReplyAIProvider = nil
	}
	if settings.IMSessionAIProvider != nil && settings.IMSessionAIProvider.AIProviderID == aiProviderID {
		settings.IMSessionAIProvider = nil
	}
	return s.repo.Save(settings)
}

func (s *settingsServiceImpl) SaveAgentRoles(updates model.AgentRoles) (*model.Settings, error) {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return nil, err
	}
	if len(updates) == 0 {
		return settings, nil
	}
	if settings.AgentRoles == nil {
		settings.AgentRoles = make(model.AgentRoles)
	}
	for role, agentID := range updates {
		switch role {
		case model.AgentRoleTitleGeneration:
			settings.TitleGenerationAIProvider = nil
		case model.AgentRoleGroupReply:
			settings.GroupReplyAIProvider = nil
		case model.AgentRoleIMSession:
			settings.IMSessionAIProvider = nil
		default:
			return nil, fmt.Errorf("unknown Agent role %q", role)
		}
		if agentID == "" {
			delete(settings.AgentRoles, role)
		} else {
			settings.AgentRoles[role] = agentID
		}
	}
	if err := s.repo.Save(settings); err != nil {
		return nil, err
	}
	return settings, nil
}

func (s *settingsServiceImpl) GetACPEnvVars(aiProviderType string) map[string]string {
	settings, err := s.repo.Get()
	if err != nil || settings == nil {
		return nil
	}
	normalizeACPEnvVars(settings)
	result := model.EnabledACPEnvVars(envVarsForAIProvider(settings.ACPEnvVars, aiProviderType))
	if settings.ACPProxyBindings[probe.ACPAIProviderEnvKey(aiProviderType)] && s.proxyAddress != nil {
		return aiproviderproxy.ApplyEnv(result, s.proxyAddress())
	}
	if len(result) == 0 {
		return nil
	}
	return result
}

func (s *settingsServiceImpl) GetACPEnvVersion(aiProviderType string) int64 {
	settings, err := s.repo.Get()
	if err != nil || settings == nil {
		return 0
	}
	aiProviderID := probe.ACPAIProviderEnvKey(aiProviderType)
	return settings.ACPEnvVersions[aiProviderID]
}

func normalizeACPEnvVars(settings *model.Settings) {
	if settings == nil || len(settings.ACPEnvVars) == 0 {
		return
	}
	type envSource struct {
		savedKey string
		envKey   string
		entries  []model.ACPEnvVarEntry
		priority int
	}
	sources := make([]envSource, 0, len(settings.ACPEnvVars))
	for savedKey, entries := range settings.ACPEnvVars {
		envKey, priority := probe.ACPAIProviderEnvKeyPriority(savedKey)
		sources = append(sources, envSource{
			savedKey: savedKey,
			envKey:   envKey,
			entries:  entries,
			priority: priority,
		})
	}
	sort.Slice(sources, func(i, j int) bool {
		if sources[i].envKey != sources[j].envKey {
			return sources[i].envKey < sources[j].envKey
		}
		if sources[i].priority != sources[j].priority {
			return sources[i].priority > sources[j].priority
		}
		return sources[i].savedKey < sources[j].savedKey
	})
	normalized := make(map[string][]model.ACPEnvVarEntry)
	seen := make(map[string]map[string]bool)
	for _, source := range sources {
		if seen[source.envKey] == nil {
			seen[source.envKey] = make(map[string]bool)
		}
		for _, entry := range source.entries {
			if entry.Key == "" || seen[source.envKey][entry.Key] {
				continue
			}
			seen[source.envKey][entry.Key] = true
			normalized[source.envKey] = append(normalized[source.envKey], entry)
		}
	}
	settings.ACPEnvVars = normalized
}

func envVarsForAIProvider(envMap map[string][]model.ACPEnvVarEntry, aiProviderType string) []model.ACPEnvVarEntry {
	type source struct {
		key      string
		entries  []model.ACPEnvVarEntry
		priority int
	}
	var sources []source
	for _, key := range probe.ACPAIProviderEnvLookupKeys(aiProviderType) {
		if entries := envMap[key]; len(entries) > 0 {
			_, keyPriority := probe.ACPAIProviderEnvKeyPriority(key)
			sources = append(sources, source{key: key, entries: entries, priority: keyPriority})
		}
	}
	sort.Slice(sources, func(i, j int) bool {
		if sources[i].priority != sources[j].priority {
			return sources[i].priority > sources[j].priority
		}
		return sources[i].key < sources[j].key
	})
	var out []model.ACPEnvVarEntry
	seen := make(map[string]bool)
	for _, source := range sources {
		for _, entry := range source.entries {
			if entry.Key == "" || seen[entry.Key] {
				continue
			}
			seen[entry.Key] = true
			out = append(out, entry)
		}
	}
	return out
}

func cloneACPEnvVarEntries(in []model.ACPEnvVarEntry) []model.ACPEnvVarEntry {
	if len(in) == 0 {
		return nil
	}
	out := make([]model.ACPEnvVarEntry, len(in))
	copy(out, in)
	return out
}

func cloneACPEnvVarMap(in map[string][]model.ACPEnvVarEntry) map[string][]model.ACPEnvVarEntry {
	if in == nil {
		return nil
	}
	out := make(map[string][]model.ACPEnvVarEntry, len(in))
	for key, entries := range in {
		out[key] = cloneACPEnvVarEntries(entries)
	}
	return out
}

func cloneInt64Map(in map[string]int64) map[string]int64 {
	if in == nil {
		return nil
	}
	out := make(map[string]int64, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func (s *settingsServiceImpl) findAIProvider(ctx context.Context, identifier string) (catalog.ResolvedAIProvider, bool, error) {
	if s.aiProviderCatalog == nil {
		if builtin, ok := catalog.ResolveBuiltin(identifier); ok {
			binding := catalog.BindingForBuiltin(builtin)
			return catalog.ResolvedAIProvider{
				AIProviderID:          builtin.AIProviderID,
				Revision:              binding.Revision,
				RuntimeKey:            binding.RuntimeKey,
				Definition:            binding.Definition,
				Command:               builtin.Command,
				Bin:                   builtin.Bin,
				SupportsHeadlessPrint: builtin.SupportsHeadlessPrint,
				Lifecycle:             model.AIProviderLifecycleActive,
			}, true, nil
		}
		return catalog.ResolvedAIProvider{}, false, nil
	}
	return s.aiProviderCatalog.Resolve(ctx, identifier)
}

func (s *settingsServiceImpl) GetLarkConfig() (appID, appSecret string) {
	settings, err := s.repo.Get()
	if err != nil {
		logger.Error("[settings] GetLarkConfig: read failed: %v", err)
		return "", ""
	}
	return settings.LarkAppID, settings.LarkAppSecret
}

func (s *settingsServiceImpl) GetLarkIMSenderIDs() (adminSenderID, sophiaSenderID string) {
	settings, err := s.repo.Get()
	if err != nil {
		logger.Error("[settings] GetLarkIMSenderIDs: read failed: %v", err)
		return "", ""
	}
	return settings.LarkIMAdminSenderID, settings.LarkIMSophiaSenderID
}

func (s *settingsServiceImpl) GetWeChatAdminIDs() []string {
	settings, err := s.repo.Get()
	if err != nil {
		logger.Error("[settings] GetWeChatAdminIDs: read failed: %v", err)
		return nil
	}
	if len(settings.WeChatAdminIDs) == 0 {
		return nil
	}
	out := make([]string, 0, len(settings.WeChatAdminIDs))
	for _, id := range settings.WeChatAdminIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func (s *settingsServiceImpl) AddWeChatAdminID(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return err
	}
	for _, existing := range settings.WeChatAdminIDs {
		if strings.TrimSpace(existing) == id {
			return nil
		}
	}
	settings.WeChatAdminIDs = append(settings.WeChatAdminIDs, id)
	return s.repo.Save(settings)
}

func (s *settingsServiceImpl) RemoveWeChatAdminID(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	settings, err := s.repo.Get()
	if err != nil {
		return err
	}
	filtered := make([]string, 0, len(settings.WeChatAdminIDs))
	for _, existing := range settings.WeChatAdminIDs {
		if strings.TrimSpace(existing) == id {
			continue
		}
		filtered = append(filtered, existing)
	}
	settings.WeChatAdminIDs = filtered
	return s.repo.Save(settings)
}
