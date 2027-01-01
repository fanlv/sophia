package install

import (
	"maps"
	"net/http"

	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/types/model"
)

// ReleaseEnv lets manus-acp reach GitHub through the execution environment's
// running proxy without binding Manus API traffic to it. Explicit provider
// proxies take precedence. Resolve the proxy at operation time as ports change.
func ReleaseEnv(configured func(string) map[string]string, proxy func() model.AIProviderProxySummary) func(string) map[string]string {
	return func(id string) map[string]string {
		env := configured(id)
		if id != "manus" {
			return env
		}
		if existing := httputil.AIProviderProxyFromEnv(env); existing.HTTPS != "" {
			// Go HTTPS clients do not read ALL_PROXY or HTTP_PROXY.
			if env["https_proxy"] == "" && env["HTTPS_PROXY"] == "" {
				env = maps.Clone(env)
				env["HTTPS_PROXY"] = existing.HTTPS
			}
			return env
		}
		summary := proxy()
		if !summary.Enabled || summary.Status != "ready" || summary.Address == "" {
			return env
		}
		return aiproviderproxy.ApplyEnv(maps.Clone(env), summary.Address)
	}
}

func httpClientForEnv(env map[string]string, checkRedirect func(*http.Request, []*http.Request) error) *http.Client {
	client := httputil.AIProviderProxyFromEnv(env).Client()
	client.CheckRedirect = checkRedirect
	return client
}
