package aiproviderproxy

import (
	"errors"
	"fmt"
	"maps"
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
var scriptPurposes = []model.ProxyPurpose{model.ProxyShell, model.ProxyHook}
var integrationPurposes = []model.ProxyPurpose{model.ProxyAPNS, model.ProxyLark, model.ProxyWeChat}

func routingPurposes(provider string, integrations bool) []model.ProxyPurpose {
	if provider != "" {
		return providerPurposes
	}
	if integrations {
		return slices.Concat(integrationPurposes, scriptPurposes)
	}
	return scriptPurposes
}

func (s *Service) SetRoute(provider string, integrations bool, input model.ProxyRoutingRequest) (bool, error) {
	if !slices.Contains(routingPurposes(provider, integrations), input.Purpose) {
		return false, errors.New("unsupported proxy purpose")
	}
	if input.Mode == "" || !input.Mode.Valid() {
		return false, errors.New("proxy mode must be inherit, sophia, or direct")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.initError != nil {
		return false, s.initError
	}
	mode := input.Mode
	if mode == model.ProxyInherit {
		mode = ""
	}
	if s.state.Routing[provider][input.Purpose] == mode {
		return false, nil
	}
	next := s.state
	next.Routing = maps.Clone(next.Routing)
	if next.Routing == nil {
		next.Routing = make(map[string]map[model.ProxyPurpose]model.ProxyMode)
	}
	routes := maps.Clone(next.Routing[provider])
	if routes == nil {
		routes = make(map[model.ProxyPurpose]model.ProxyMode)
	}
	if mode == "" {
		delete(routes, input.Purpose)
	} else {
		routes[input.Purpose] = mode
	}
	if len(routes) == 0 {
		delete(next.Routing, provider)
	} else {
		next.Routing[provider] = routes
	}
	err := s.saveLocked(next)
	return err == nil, err
}

func (s *Service) Mode(provider string, purpose model.ProxyPurpose) model.ProxyMode {
	s.mu.Lock()
	defer s.mu.Unlock()
	if mode := s.state.Routing[provider][purpose]; mode != "" {
		return mode
	}
	return model.ProxyInherit
}

func (s *Service) ProviderEnv(purpose model.ProxyPurpose, inherited func(string) map[string]string) func(string) map[string]string {
	return func(provider string) map[string]string {
		return s.ApplyProviderRoute(provider, purpose, inherited(provider))
	}
}

func (s *Service) ApplyProviderRoute(provider string, purpose model.ProxyPurpose, env map[string]string) map[string]string {
	switch s.Mode(provider, purpose) {
	case model.ProxySophia:
		return routedProxyEnv(env, s.EnvAddress())
	case model.ProxyDirect:
		clean := maps.Clone(env)
		if clean == nil {
			clean = make(map[string]string)
		}
		maps.DeleteFunc(clean, func(key, _ string) bool { return executil.IsProxyVariable(key) })
		clean["no_proxy"], clean["NO_PROXY"] = "*", "*"
		clean["npm_config_noproxy"] = "*"
		return clean
	default:
		return env
	}
}

func routedProxyEnv(env map[string]string, address string) map[string]string {
	routed := ApplyEnv(maps.Clone(env), address)
	maps.DeleteFunc(routed, func(key, _ string) bool {
		lower := strings.ToLower(key)
		return lower == "ftp_proxy" || (strings.HasPrefix(lower, "npm_config_") && executil.IsProxyVariable(key))
	})
	routed["npm_config_proxy"] = address
	routed["npm_config_https_proxy"] = address
	routed["npm_config_noproxy"] = routed["NO_PROXY"]
	return routed
}

func (s *Service) Routing(provider string, integrations bool, inherited func(model.ProxyPurpose) map[string]string) []model.ProxyRoute {
	purposes := routingPurposes(provider, integrations)
	summary := s.Summary()
	address := s.EnvAddress()
	result := make([]model.ProxyRoute, 0, len(purposes))
	for _, purpose := range purposes {
		mode := s.Mode(provider, purpose)
		route := model.ProxyRoute{Purpose: purpose, Mode: mode, Effective: string(mode)}
		if mode == model.ProxyInherit {
			env := processProxyEnv()
			if inherited != nil {
				env = inherited(purpose)
			}
			config := httputil.AIProviderProxyFromEnv(env)
			switch {
			case slices.Contains(strings.Split(BypassList(env), ","), "*"):
				route.Effective = string(model.ProxyDirect)
			case config.HTTP == address || config.HTTPS == address || httputil.IsUnavailableProxy(config.HTTP) || httputil.IsUnavailableProxy(config.HTTPS):
				route.Effective = string(model.ProxySophia)
			case config.HTTP != "" || config.HTTPS != "":
				route.Effective = "environment"
			default:
				route.Effective = string(model.ProxyDirect)
			}
		}
		if route.Effective == string(model.ProxySophia) && summary.Status != "ready" {
			route.Error = proxyUnavailable(summary).Error()
		}
		result = append(result, route)
	}
	return result
}

func (s *Service) HTTPProxy(purpose model.ProxyPurpose) func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		switch s.Mode("", purpose) {
		case model.ProxySophia:
			address, err := s.readyAddress()
			if err != nil {
				return nil, err
			}
			return url.Parse(address)
		case model.ProxyDirect:
			return nil, nil
		default:
			return http.ProxyFromEnvironment(req)
		}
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

// ScriptEnv returns a proxy-only overlay. A nil overlay preserves the shell's
// inherited environment and its existing script variables.
func (s *Service) ScriptEnv(purpose model.ProxyPurpose, override model.ProxyMode) (map[string]string, error) {
	if !override.Valid() {
		return nil, errors.New("invalid script proxy mode")
	}
	if override == "" || override == model.ProxyInherit {
		override = s.Mode("", purpose)
	}
	switch override {
	case model.ProxySophia:
		address, err := s.readyAddress()
		if err != nil {
			return nil, err
		}
		return routedProxyEnv(processProxyEnv(), address), nil
	case model.ProxyDirect:
		return map[string]string{"no_proxy": "*", "NO_PROXY": "*", "npm_config_noproxy": "*"}, nil
	default:
		return nil, nil
	}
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
