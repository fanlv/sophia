package aiproviderproxy

import (
	"errors"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/types/model"
)

var providerPurposes = []model.ProxyPurpose{model.ProxyModel, model.ProxyLogin, model.ProxyUsage, model.ProxyRelease}
var environmentPurposes = []model.ProxyPurpose{model.ProxySkills, model.ProxyShell, model.ProxyHook}
var localPurposes = []model.ProxyPurpose{
	model.ProxyAPNS, model.ProxyLark, model.ProxyWeChat, model.ProxyIcons, model.ProxyPricing,
}

// LegacyProviderProxy is read once when the provider-wide defaults are
// converted to per-purpose switches.
type LegacyProviderProxy struct {
	Bound bool
	Env   map[string]string
}

func (s *Service) MigrateRouting(legacy map[string]LegacyProviderProxy, local bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.RoutingMigrated || s.initError != nil {
		return nil
	}
	next := s.state
	next.RoutingMigrated = true
	next.Routing = make(map[string]map[model.ProxyPurpose]model.ProxyMode, len(s.state.Routing)+len(legacy))
	for provider, routes := range s.state.Routing {
		for purpose, mode := range routes {
			if mode.Valid() {
				storeRoute(next.Routing, provider, purpose, mode)
			}
		}
	}

	summary := s.summaryLocked()
	for provider, config := range legacy {
		usesProxy := config.Bound || usesManagedProxy(config.Env, summary.Address)
		if usesProxy && !slices.Contains(strings.Split(BypassList(config.Env), ","), "*") {
			for _, purpose := range providerPurposes {
				if next.Routing[provider][purpose] == "" {
					storeRoute(next.Routing, provider, purpose, model.ProxySophia)
				}
			}
		}
	}
	// Manus release commands used the running managed proxy when there was
	// no provider proxy. Capture that choice while migrating the saved state.
	if manus := legacy["manus"]; next.Routing["manus"][model.ProxyRelease] == "" &&
		!manus.Bound && httputil.AIProviderProxyFromEnv(manus.Env).HTTPS == "" &&
		summary.Enabled && summary.Address != "" {
		storeRoute(next.Routing, "manus", model.ProxyRelease, model.ProxySophia)
	}
	if env := processProxyEnv(); usesManagedProxy(env, summary.Address) &&
		!slices.Contains(strings.Split(BypassList(env), ","), "*") {
		for _, purpose := range routingPurposes("", local) {
			if next.Routing[""][purpose] == "" {
				storeRoute(next.Routing, "", purpose, model.ProxySophia)
			}
		}
	}
	return s.saveLocked(next)
}

func usesManagedProxy(env map[string]string, address string) bool {
	if address == "" {
		return false
	}
	_, port, err := net.SplitHostPort(strings.TrimPrefix(address, "http://"))
	if err != nil {
		return false
	}
	config := httputil.AIProviderProxyFromEnv(env)
	for _, value := range []string{config.HTTPS, config.HTTP} {
		proxy, err := url.Parse(value)
		if err != nil || proxy.Scheme != "http" || proxy.Port() != port {
			continue
		}
		host := proxy.Hostname()
		if strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback() {
			return true
		}
	}
	return false
}

func storeRoute(routes map[string]map[model.ProxyPurpose]model.ProxyMode, provider string, purpose model.ProxyPurpose, mode model.ProxyMode) {
	if routes[provider] == nil {
		routes[provider] = make(map[model.ProxyPurpose]model.ProxyMode)
	}
	routes[provider][purpose] = mode
}

func routingPurposes(provider string, local bool) []model.ProxyPurpose {
	if provider != "" {
		return providerPurposes
	}
	if local {
		return slices.Concat(localPurposes, environmentPurposes)
	}
	return environmentPurposes
}

func (s *Service) SetRoute(provider string, local bool, input model.ProxyRoutingRequest) (bool, error) {
	if !slices.Contains(routingPurposes(provider, local), input.Purpose) {
		return false, errors.New("unsupported proxy purpose")
	}
	if !input.Mode.Valid() {
		return false, errors.New("proxy mode must be sophia or direct")
	}
	return s.setRoutes(provider, []model.ProxyPurpose{input.Purpose}, input.Mode)
}

// SetProviderProxy applies the legacy bulk switch to the individual routes.
func (s *Service) SetProviderProxy(provider string, bound bool) (bool, error) {
	mode := model.ProxyDirect
	if bound {
		mode = model.ProxySophia
	}
	return s.setRoutes(provider, providerPurposes, mode)
}

func (s *Service) setRoutes(provider string, purposes []model.ProxyPurpose, mode model.ProxyMode) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.initError != nil {
		return false, s.initError
	}
	current := s.state.Routing[provider]
	if !slices.ContainsFunc(purposes, func(purpose model.ProxyPurpose) bool {
		return routeMode(current[purpose]) != mode
	}) {
		return false, nil
	}
	next := s.state
	next.Routing = maps.Clone(next.Routing)
	if next.Routing == nil {
		next.Routing = make(map[string]map[model.ProxyPurpose]model.ProxyMode)
	}
	next.Routing[provider] = maps.Clone(current)
	for _, purpose := range purposes {
		storeRoute(next.Routing, provider, purpose, mode)
	}
	err := s.saveLocked(next)
	return err == nil, err
}

func (s *Service) Mode(provider string, purpose model.ProxyPurpose) model.ProxyMode {
	s.mu.Lock()
	defer s.mu.Unlock()
	return routeMode(s.state.Routing[provider][purpose])
}

func routeMode(mode model.ProxyMode) model.ProxyMode {
	if mode.Valid() {
		return mode
	}
	return model.ProxyDirect
}

func (s *Service) ProviderBinding(provider string) model.AIProviderProxyBinding {
	s.mu.Lock()
	defer s.mu.Unlock()
	bound := !slices.ContainsFunc(providerPurposes, func(purpose model.ProxyPurpose) bool {
		return s.state.Routing[provider][purpose] != model.ProxySophia
	})
	return model.AIProviderProxyBinding{AIProviderProxySummary: s.summaryLocked(), Bound: bound}
}

func (s *Service) ProviderEnv(purpose model.ProxyPurpose, configured func(string) map[string]string) func(string) map[string]string {
	return func(provider string) map[string]string {
		return s.ApplyProviderRoute(provider, purpose, configured(provider))
	}
}

func (s *Service) ApplyProviderRoute(provider string, purpose model.ProxyPurpose, env map[string]string) map[string]string {
	var route map[string]string
	if s.Mode(provider, purpose) == model.ProxySophia {
		route = proxyEnv(s.EnvAddress())
	} else {
		route = directEnv()
	}
	effective := maps.Clone(env)
	if effective == nil {
		return route
	}
	maps.DeleteFunc(effective, func(key, _ string) bool { return executil.IsProxyVariable(key) })
	maps.Copy(effective, route)
	return effective
}

func proxyEnv(address string) map[string]string {
	routed := ApplyEnv(nil, address)
	routed["npm_config_proxy"] = address
	routed["npm_config_https_proxy"] = address
	routed["npm_config_noproxy"] = routed["NO_PROXY"]
	return routed
}

func directEnv() map[string]string {
	return map[string]string{"no_proxy": "*", "NO_PROXY": "*", "npm_config_noproxy": "*"}
}

func (s *Service) Routing(provider string, local bool) []model.ProxyRoute {
	purposes := routingPurposes(provider, local)
	s.mu.Lock()
	defer s.mu.Unlock()
	summary := s.summaryLocked()
	result := make([]model.ProxyRoute, 0, len(purposes))
	for _, purpose := range purposes {
		mode := routeMode(s.state.Routing[provider][purpose])
		route := model.ProxyRoute{Purpose: purpose, Mode: mode, Effective: string(mode)}
		if mode == model.ProxySophia && summary.Status != "ready" {
			route.Error = proxyUnavailable(summary).Error()
		}
		result = append(result, route)
	}
	return result
}

func (s *Service) HTTPProxy(purpose model.ProxyPurpose) func(*http.Request) (*url.URL, error) {
	return func(*http.Request) (*url.URL, error) {
		if s.Mode("", purpose) != model.ProxySophia {
			return nil, nil
		}
		address, err := s.readyAddress()
		if err != nil {
			return nil, err
		}
		return url.Parse(address)
	}
}

func (s *Service) HTTPTransport(purpose model.ProxyPurpose) *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = s.HTTPProxy(purpose)
	return transport
}

func (s *Service) readyAddress() (string, error) {
	summary := s.Summary()
	if summary.Status != "ready" {
		return "", proxyUnavailable(summary)
	}
	return summary.Address, nil
}

func proxyUnavailable(summary model.AIProviderProxySummary) error {
	if summary.Error != "" {
		return fmt.Errorf("Sophia proxy is unavailable in this execution environment: %s", summary.Error)
	}
	return fmt.Errorf("Sophia proxy is unavailable in this execution environment (%s)", summary.Status)
}

// ScriptEnv replaces proxy variables while leaving other script variables intact.
func (s *Service) ScriptEnv(purpose model.ProxyPurpose) (map[string]string, error) {
	if s.Mode("", purpose) != model.ProxySophia {
		return directEnv(), nil
	}
	address, err := s.readyAddress()
	if err != nil {
		return nil, err
	}
	return proxyEnv(address), nil
}

func processProxyEnv() map[string]string {
	result := make(map[string]string)
	for _, entry := range os.Environ() {
		key, value, ok := strings.Cut(entry, "=")
		if ok && executil.IsProxyVariable(key) {
			result[key] = value
		}
	}
	return result
}
