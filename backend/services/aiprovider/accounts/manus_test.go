package accounts

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/types/model"
)

func testManusSessionJWT(t *testing.T, claims map[string]any) string {
	t.Helper()
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payloadBytes, err := json.Marshal(claims)
	if err != nil {
		t.Fatalf("marshal test JWT claims: %v", err)
	}
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	return header + "." + payload + ".test-signature"
}

func TestManusInternalCostProxyRoutingForRealEndpoint(t *testing.T) {
	env := aiproviderproxy.ApplyEnv(nil, "http://127.0.0.1:17890")
	proxy := httputil.AIProviderProxyFromEnv(env)
	req, err := http.NewRequest(http.MethodPost, "https://api.manus.im/user.v1.UserService/GetInternalCostSummary", nil)
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	got, err := proxy.ProxyFunc()(req)
	if err != nil {
		t.Fatalf("ProxyFunc() error: %v", err)
	}
	if got == nil || got.String() != "http://127.0.0.1:17890" {
		t.Fatalf("ProxyFunc() = %v, want http://127.0.0.1:17890", got)
	}
}

func TestManusUsageUsesSophiaProxyEnv(t *testing.T) {
	var proxyHits atomic.Int32
	var gotAuth, gotProtocol, gotHost, gotPath, gotBody string
	proxyServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		gotAuth = r.Header.Get("Authorization")
		gotProtocol = r.Header.Get("Connect-Protocol-Version")
		gotHost = r.Host
		gotPath = r.URL.Path
		body, _ := io.ReadAll(r.Body)
		gotBody = string(body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"month":"2026-04","dayCostUsd":12.5,"weekCostUsd":48.25,"monthCostUsd":199.75}`))
	}))
	defer proxyServer.Close()

	prevEndpoint := manusInternalCostEndpoint
	manusInternalCostEndpoint = "http://manus-cost.example.test/user.v1.UserService/GetInternalCostSummary"
	defer func() { manusInternalCostEndpoint = prevEndpoint }()

	jwt := testManusSessionJWT(t, map[string]any{
		"user_id":  "100000000000000001",
		"email":    "user@example.com",
		"team_uid": "team_test_123",
		"exp":      time.Now().Add(24 * time.Hour).Unix(),
	})

	svc, err := NewServiceAt(t.TempDir(), func(id string) map[string]string {
		if id != "manus" {
			return nil
		}
		return aiproviderproxy.ApplyEnv(nil, proxyServer.URL)
	})
	if err != nil {
		t.Fatalf("NewServiceAt: %v", err)
	}
	if err := svc.Mutate(context.Background(), "manus", model.AIProviderAccountMutation{
		Action:   "save_session_jwt",
		Revision: 0,
		Secret:   jwt,
	}); err != nil {
		t.Fatalf("save_session_jwt: %v", err)
	}

	usage, err := svc.SubscriptionUsage(context.Background(), "manus")
	if err != nil {
		t.Fatalf("SubscriptionUsage() error: %v", err)
	}
	if proxyHits.Load() != 1 {
		t.Fatalf("expected 1 proxied request, got %d", proxyHits.Load())
	}
	if gotAuth != "Bearer "+jwt {
		t.Fatalf("Authorization = %q, want Bearer <jwt>", gotAuth)
	}
	if gotProtocol != "1" {
		t.Fatalf("Connect-Protocol-Version = %q, want 1", gotProtocol)
	}
	if gotHost != "manus-cost.example.test" || gotPath != "/user.v1.UserService/GetInternalCostSummary" {
		t.Fatalf("proxied target = %s%s", gotHost, gotPath)
	}
	if gotBody != "{}" {
		t.Fatalf("body = %q, want {}", gotBody)
	}
	if usage.Manus == nil || usage.Manus.InternalCost == nil {
		t.Fatalf("expected Manus internal cost in usage response: %+v", usage)
	}
	if usage.Manus.InternalCost.Month != "2026-04" ||
		usage.Manus.InternalCost.DayCostUSD == nil || *usage.Manus.InternalCost.DayCostUSD != 12.5 ||
		usage.Manus.InternalCost.WeekCostUSD == nil || *usage.Manus.InternalCost.WeekCostUSD != 48.25 ||
		usage.Manus.InternalCost.MonthCostUSD == nil || *usage.Manus.InternalCost.MonthCostUSD != 199.75 {
		t.Fatalf("unexpected internal cost: %+v", usage.Manus.InternalCost)
	}
	if usage.Identity.Email != "user@example.com" || usage.Manus.UserID != "100000000000000001" {
		t.Fatalf("unexpected identity/user: %+v %+v", usage.Identity, usage.Manus)
	}
}

func TestFetchManusInternalCostStoppedSophiaProxyError(t *testing.T) {
	env := aiproviderproxy.ApplyEnv(nil, "http://127.0.0.1:0")
	_, err := fetchManusInternalCost(context.Background(), env, "hdr.payload.sig", manusJWTClaims{})
	if err == nil {
		t.Fatal("expected error when the Manus usage proxy is enabled but stopped")
	}
	if !strings.Contains(err.Error(), "Sophia proxy is unavailable for Manus usage") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestFetchManusInternalCostHTTP409Hints(t *testing.T) {
	conflictServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
	}))
	defer conflictServer.Close()

	prevEndpoint := manusInternalCostEndpoint
	defer func() { manusInternalCostEndpoint = prevEndpoint }()

	// Direct (no proxy)
	manusInternalCostEndpoint = conflictServer.URL
	_, err := fetchManusInternalCost(context.Background(), nil, "hdr.payload.sig", manusJWTClaims{})
	if err == nil || !strings.Contains(err.Error(), "Enable the usage proxy in Proxy configuration") {
		t.Fatalf("expected direct 409 hint mentioning Sophia proxy, got: %v", err)
	}

	// Via proxy
	manusInternalCostEndpoint = "http://manus-cost.example.test/user.v1.UserService/GetInternalCostSummary"
	env := aiproviderproxy.ApplyEnv(nil, conflictServer.URL)
	_, err = fetchManusInternalCost(context.Background(), env, "hdr.payload.sig", manusJWTClaims{})
	if err == nil || !strings.Contains(err.Error(), "switch to a proxy node in a supported region") {
		t.Fatalf("expected proxied 409 hint mentioning proxy node, got: %v", err)
	}
}

func TestManusModelsPersistAcrossReloadAndClearJWT(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"data": {
				"candidates": [
					{
						"id": "claude-sonnet-4-6",
						"displayName": "Claude Sonnet 4.6",
						"speedModes": ["normal", "fast"],
						"subModelSelectable": true,
						"codingTier": "S+",
						"contextTokens": 200000
					},
					{
						"id": "gpt-5.4",
						"displayName": "GPT-5.4",
						"contextTokens": 1000000
					}
				]
			}
		}`))
	}))
	defer server.Close()

	prevEndpoint := manusModelCandidatesEndpoint
	manusModelCandidatesEndpoint = server.URL
	defer func() { manusModelCandidatesEndpoint = prevEndpoint }()

	jwt := testManusSessionJWT(t, map[string]any{
		"user_id": "100000000000000002",
		"email":   "models@example.com",
		"exp":     time.Now().Add(24 * time.Hour).Unix(),
	})

	dir := t.TempDir()
	emptyEnv := func(string) map[string]string { return nil }
	svc, err := NewServiceAt(dir, emptyEnv)
	if err != nil {
		t.Fatalf("NewServiceAt: %v", err)
	}
	if err := svc.Mutate(context.Background(), "manus", model.AIProviderAccountMutation{
		Action:   "save_session_jwt",
		Revision: 0,
		Secret:   jwt,
	}); err != nil {
		t.Fatalf("save_session_jwt: %v", err)
	}

	beforeInfo, err := svc.Info(context.Background(), "manus", "")
	if err != nil {
		t.Fatalf("Info before Models: %v", err)
	}

	res, err := svc.Models(context.Background(), "manus")
	if err != nil {
		t.Fatalf("Models() error: %v", err)
	}
	if hits.Load() != 1 {
		t.Fatalf("expected 1 fetch request, got %d", hits.Load())
	}
	if res.CheckedAt <= 0 || len(res.Models) != 2 {
		t.Fatalf("unexpected Models() response: %+v", res)
	}

	afterInfo, err := svc.Info(context.Background(), "manus", "")
	if err != nil {
		t.Fatalf("Info after Models: %v", err)
	}
	if afterInfo.Revision != beforeInfo.Revision {
		t.Fatalf("Models() must not bump Revision: got %d want %d", afterInfo.Revision, beforeInfo.Revision)
	}
	if afterInfo.ManusModelsCheckedAt != res.CheckedAt || len(afterInfo.ManusModels) != 2 {
		t.Fatalf("Info() missing persisted models: %+v", afterInfo)
	}

	// Mutating the returned slice must not corrupt cached service state.
	cached := svc.CachedManusModels()
	cached[0].ID = "mutated"
	if got := svc.CachedManusModels()[0].ID; got != "claude-sonnet-4-6" {
		t.Fatalf("CachedManusModels() was not defensively cloned: got %q", got)
	}

	// Reloading from disk must preserve cached models and timestamp.
	reloaded, err := NewServiceAt(dir, emptyEnv)
	if err != nil {
		t.Fatalf("reload NewServiceAt: %v", err)
	}
	reloadedInfo, err := reloaded.Info(context.Background(), "manus", "")
	if err != nil {
		t.Fatalf("reloaded Info: %v", err)
	}
	if reloadedInfo.ManusModelsCheckedAt != res.CheckedAt || len(reloadedInfo.ManusModels) != 2 || reloadedInfo.ManusModels[1].ID != "gpt-5.4" {
		t.Fatalf("reloaded Info missing persisted models: %+v", reloadedInfo)
	}

	// Clearing session JWT must keep cached custom models available.
	if err := reloaded.Mutate(context.Background(), "manus", model.AIProviderAccountMutation{
		Action:   "clear_session_jwt",
		Revision: reloadedInfo.Revision,
	}); err != nil {
		t.Fatalf("clear_session_jwt: %v", err)
	}
	clearedInfo, err := reloaded.Info(context.Background(), "manus", "")
	if err != nil {
		t.Fatalf("Info after clear_session_jwt: %v", err)
	}
	if clearedInfo.SessionJWTConfigured {
		t.Fatal("expected SessionJWTConfigured = false after clear_session_jwt")
	}
	if len(clearedInfo.ManusModels) != 2 || clearedInfo.ManusModelsCheckedAt != res.CheckedAt {
		t.Fatalf("clear_session_jwt must retain cached Manus models: %+v", clearedInfo)
	}
}
