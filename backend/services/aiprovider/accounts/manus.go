package accounts

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/types/model"
)

var (
	manusInternalCostEndpoint    = "https://api.manus.im/user.v1.UserService/GetInternalCostSummary"
	manusModelCandidatesEndpoint = "https://api.manus.im/api/chat/listMainModelCandidates"
)

type manusJWTClaims struct {
	UserID    string
	Email     string
	TeamUID   string
	ExpiresAt int64
}

func parseManusSessionJWT(raw string) (string, manusJWTClaims, error) {
	token := strings.TrimSpace(raw)
	token = strings.Trim(token, `"`)
	if len(token) >= 7 && strings.EqualFold(token[:7], "Bearer ") {
		token = strings.TrimSpace(token[7:])
	}
	if strings.HasPrefix(token, "session_id=") {
		token = strings.TrimSpace(strings.TrimPrefix(token, "session_id="))
	}
	token = strings.Trim(token, `"`)
	if token == "" || len(token) > 8192 || strings.ContainsAny(token, "\r\n\x00 \t") {
		return "", manusJWTClaims{}, fmt.Errorf("%w: enter a valid Manus session JWT", ErrInvalid)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
		return "", manusJWTClaims{}, fmt.Errorf("%w: Manus session JWT must have three dot-separated parts", ErrInvalid)
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		payloadBytes, err = base64.URLEncoding.DecodeString(parts[1])
		if err != nil {
			return "", manusJWTClaims{}, fmt.Errorf("%w: decode Manus session JWT payload: %v", ErrInvalid, err)
		}
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(payloadBytes, &obj); err != nil || obj == nil {
		return "", manusJWTClaims{}, fmt.Errorf("%w: Manus session JWT payload must be a JSON object", ErrInvalid)
	}
	var payload struct {
		UserID  string  `json:"user_id"`
		Email   string  `json:"email"`
		TeamUID string  `json:"team_uid"`
		Exp     float64 `json:"exp"`
	}
	_ = json.Unmarshal(payloadBytes, &payload)
	claims := manusJWTClaims{
		UserID:  strings.TrimSpace(payload.UserID),
		Email:   strings.TrimSpace(payload.Email),
		TeamUID: strings.TrimSpace(payload.TeamUID),
	}
	if payload.Exp > 0 {
		claims.ExpiresAt = int64(payload.Exp)
	}
	return token, claims, nil
}

func redactSecret(text, secret string) string {
	if secret == "" {
		return text
	}
	return strings.ReplaceAll(text, secret, "[redacted]")
}

func newManusHTTPClient(env map[string]string) (*http.Client, httputil.AIProviderProxyConfig, error) {
	proxy := httputil.AIProviderProxyFromEnv(env)
	if proxy.HTTPS == "http://127.0.0.1:0" || proxy.HTTP == "http://127.0.0.1:0" {
		return nil, proxy, errors.New("Sophia proxy is unavailable for Manus usage. Start it in Proxy or select direct in Proxy configuration.")
	}
	client := proxy.Client()
	client.Timeout = 15 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client, proxy, nil
}

func formatManusGatewayConflict(action string, proxy httputil.AIProviderProxyConfig) error {
	if proxy.HTTPS == "" && proxy.HTTP == "" {
		return fmt.Errorf("%s returned HTTP 409 (blocked by Manus gateway). Enable the usage proxy in Proxy configuration and select a supported node in Proxy.", action)
	}
	return fmt.Errorf("%s returned HTTP 409 (blocked by Manus gateway; switch to a proxy node in a supported region)", action)
}

func fetchManusInternalCost(ctx context.Context, env map[string]string, token string, claims manusJWTClaims) (*model.ManusInternalCost, error) {
	client, proxy, err := newManusHTTPClient(env)
	if err != nil {
		return nil, err
	}
	defer client.CloseIdleConnections()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, manusInternalCostEndpoint, strings.NewReader("{}"))
	if err != nil {
		return nil, fmt.Errorf("create Manus internal cost request: %s", redactSecret(err.Error(), token))
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("POST %s: %s", manusInternalCostEndpoint, redactSecret(err.Error(), token))
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil {
		return nil, fmt.Errorf("read Manus internal cost response: %s", redactSecret(err.Error(), token))
	}
	if len(raw) > 1<<20 {
		return nil, errors.New("read Manus internal cost response: response exceeds 1 MiB")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		detail := formatManusHTTPError(raw, token)
		if detail != "" {
			return nil, fmt.Errorf("Manus internal cost returned HTTP %d: %s", resp.StatusCode, detail)
		}
		if resp.StatusCode == http.StatusConflict {
			return nil, formatManusGatewayConflict("Manus internal cost", proxy)
		}
		return nil, fmt.Errorf("Manus internal cost returned HTTP %d", resp.StatusCode)
	}

	var payload struct {
		Month        string   `json:"month"`
		DayCostUSD   *float64 `json:"dayCostUsd"`
		WeekCostUSD  *float64 `json:"weekCostUsd"`
		MonthCostUSD *float64 `json:"monthCostUsd"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("decode Manus internal cost response: %w", err)
	}
	if strings.TrimSpace(payload.Month) == "" {
		if claims.TeamUID == "" {
			return nil, errors.New("Manus internal cost summary is empty: the saved session JWT is not from a Manus team workspace")
		}
		return nil, errors.New("Manus internal cost summary is empty: this account or workspace does not have internal cost access")
	}
	return &model.ManusInternalCost{
		Month:        strings.TrimSpace(payload.Month),
		DayCostUSD:   payload.DayCostUSD,
		WeekCostUSD:  payload.WeekCostUSD,
		MonthCostUSD: payload.MonthCostUSD,
	}, nil
}

func fetchManusModelCandidates(ctx context.Context, env map[string]string, token string) ([]model.ManusModelCandidate, error) {
	client, proxy, err := newManusHTTPClient(env)
	if err != nil {
		return nil, err
	}
	defer client.CloseIdleConnections()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manusModelCandidatesEndpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("create Manus model candidates request: %s", redactSecret(err.Error(), token))
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("GET %s: %s", manusModelCandidatesEndpoint, redactSecret(err.Error(), token))
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil {
		return nil, fmt.Errorf("read Manus model candidates response: %s", redactSecret(err.Error(), token))
	}
	if len(raw) > 1<<20 {
		return nil, errors.New("read Manus model candidates response: response exceeds 1 MiB")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		detail := formatManusHTTPError(raw, token)
		if detail == "" && resp.StatusCode == http.StatusUnauthorized {
			if challenge := strings.TrimSpace(resp.Header.Get("WWW-Authenticate")); challenge != "" {
				detail = redactSecret(challenge, token)
			}
		}
		if detail != "" {
			return nil, fmt.Errorf("Manus model list returned HTTP %d: %s", resp.StatusCode, detail)
		}
		if resp.StatusCode == http.StatusConflict {
			return nil, formatManusGatewayConflict("Manus model list", proxy)
		}
		return nil, fmt.Errorf("Manus model list returned HTTP %d", resp.StatusCode)
	}

	type rawCandidate struct {
		ID                  string   `json:"id"`
		DisplayName         string   `json:"displayName"`
		SpeedModes          []string `json:"speedModes"`
		SubModelSelectable  bool     `json:"subModelSelectable"`
		CodingScore         *float64 `json:"codingScore"`
		CodingTier          string   `json:"codingTier"`
		InputPrice          *float64 `json:"inputPrice"`
		OutputPrice         *float64 `json:"outputPrice"`
		FastMultiplier      *float64 `json:"fastMultiplier"`
		UltrafastMultiplier *float64 `json:"ultrafastMultiplier"`
		ContextTokens       *int64   `json:"contextTokens"`
		Source              string   `json:"source"`
	}
	var payload struct {
		Data *struct {
			Candidates []rawCandidate `json:"candidates"`
		} `json:"data"`
		Candidates []rawCandidate `json:"candidates"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, fmt.Errorf("decode Manus model candidates response: %w", err)
	}
	var rawCandidates []rawCandidate
	switch {
	case payload.Data != nil:
		rawCandidates = payload.Data.Candidates
	case payload.Candidates != nil:
		rawCandidates = payload.Candidates
	default:
		return nil, errors.New("decode Manus model candidates response: missing data.candidates")
	}

	models := make([]model.ManusModelCandidate, 0, len(rawCandidates))
	for _, item := range rawCandidates {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		displayName := strings.TrimSpace(item.DisplayName)
		if displayName == "" {
			displayName = id
		}
		speedModes := make([]string, 0, len(item.SpeedModes))
		for _, mode := range item.SpeedModes {
			if trimmed := strings.TrimSpace(mode); trimmed != "" {
				speedModes = append(speedModes, trimmed)
			}
		}
		models = append(models, model.ManusModelCandidate{
			ID:                  id,
			DisplayName:         displayName,
			SpeedModes:          speedModes,
			SubModelSelectable:  item.SubModelSelectable,
			CodingScore:         item.CodingScore,
			CodingTier:          strings.TrimSpace(item.CodingTier),
			InputPrice:          item.InputPrice,
			OutputPrice:         item.OutputPrice,
			FastMultiplier:      item.FastMultiplier,
			UltrafastMultiplier: item.UltrafastMultiplier,
			ContextTokens:       item.ContextTokens,
			Source:              strings.TrimSpace(item.Source),
		})
	}
	return models, nil
}


// HasManusSessionJWT reports whether a Manus session JWT is saved for this host.
func (s *Service) HasManusSessionJWT() bool {
	return strings.TrimSpace(s.snapshot("manus").SessionJWT) != ""
}

// ManusInternalCost fetches the current user's today/week/month USD spend using
// only the saved Manus session JWT and usage proxy routing. It returns (nil, nil)
// when no session JWT is configured so the composer usage bar stays opt-in.
func (s *Service) ManusInternalCost(ctx context.Context) (*model.ManusUsage, error) {
	state := s.snapshot("manus")
	rawJWT := strings.TrimSpace(state.SessionJWT)
	if rawJWT == "" {
		return nil, nil
	}
	token, claims, err := parseManusSessionJWT(rawJWT)
	if err != nil {
		return nil, err
	}
	env := s.EnvironmentFor("manus", model.ProxyUsage)
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	cost, err := fetchManusInternalCost(ctx, env, token, claims)
	if err != nil {
		return nil, err
	}
	if s.snapshot("manus").Revision != state.Revision {
		return nil, fmt.Errorf("%w while reading Manus usage, refresh again", ErrConflict)
	}
	return &model.ManusUsage{
		Email:        claims.Email,
		InternalCost: cost,
	}, nil
}

// Models reads account-scoped selectable models on the host that holds the credentials.
func (s *Service) Models(ctx context.Context, provider string) (model.AIProviderAccountModelsResponse, error) {
	result := model.AIProviderAccountModelsResponse{
		Models:    []model.ManusModelCandidate{},
		CheckedAt: time.Now().UnixMilli(),
	}
	if provider != "manus" {
		return result, fmt.Errorf("%w: %q does not support account model listing", ErrInvalid, provider)
	}
	state := s.snapshot("manus")
	rawJWT := strings.TrimSpace(state.SessionJWT)
	if rawJWT == "" {
		return result, fmt.Errorf("%w: configure the Manus session JWT first", ErrInvalid)
	}
	token, _, err := parseManusSessionJWT(rawJWT)
	if err != nil {
		return result, err
	}
	env := s.EnvironmentFor("manus", model.ProxyUsage)
	models, err := fetchManusModelCandidates(ctx, env, token)
	if err != nil {
		return result, err
	}
	s.mu.Lock()
	current := s.records["manus"]
	if current.Revision != state.Revision {
		s.mu.Unlock()
		return result, fmt.Errorf("%w while reading Manus models; refresh again", ErrConflict)
	}
	current.ManusModels = cloneManusModelCandidates(models)
	current.ManusModelsAt = result.CheckedAt
	saveErr := s.saveRecord("manus", current)
	s.mu.Unlock()
	if saveErr != nil {
		return result, saveErr
	}
	result.Models = models
	return result, nil
}

func cloneManusModelCandidates(in []model.ManusModelCandidate) []model.ManusModelCandidate {
	if len(in) == 0 {
		return nil
	}
	out := make([]model.ManusModelCandidate, len(in))
	for i, c := range in {
		c.SpeedModes = slices.Clone(c.SpeedModes)
		c.CodingScore = cloneFloat64Ptr(c.CodingScore)
		c.InputPrice = cloneFloat64Ptr(c.InputPrice)
		c.OutputPrice = cloneFloat64Ptr(c.OutputPrice)
		c.FastMultiplier = cloneFloat64Ptr(c.FastMultiplier)
		c.UltrafastMultiplier = cloneFloat64Ptr(c.UltrafastMultiplier)
		c.ContextTokens = cloneInt64Ptr(c.ContextTokens)
		out[i] = c
	}
	return out
}

func cloneFloat64Ptr(p *float64) *float64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneInt64Ptr(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func formatManusHTTPError(raw []byte, token string) string {
	var apiErr struct {
		Error *struct {
			Name    string `json:"name"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &apiErr); err == nil && apiErr.Error != nil && (apiErr.Error.Name != "" || apiErr.Error.Message != "") {
		parts := make([]string, 0, 2)
		if apiErr.Error.Name != "" {
			parts = append(parts, apiErr.Error.Name)
		}
		if apiErr.Error.Message != "" {
			parts = append(parts, apiErr.Error.Message)
		}
		return redactSecret(strings.Join(parts, ": "), token)
	}
	var connectErr struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(raw, &connectErr); err == nil && (connectErr.Code != "" || connectErr.Message != "") {
		parts := make([]string, 0, 2)
		if connectErr.Code != "" {
			parts = append(parts, connectErr.Code)
		}
		if connectErr.Message != "" {
			parts = append(parts, connectErr.Message)
		}
		return redactSecret(strings.Join(parts, ": "), token)
	}
	msg := strings.TrimSpace(string(raw))
	if len(msg) > 512 {
		msg = msg[:512] + "..."
	}
	return redactSecret(msg, token)
}

// Read on the execution host, using the same credential selection and proxy
// environment as ACP. Neither the key nor a key file's contents go in argv.
func (s *Service) manusUsage(ctx context.Context, state record, result model.AIProviderAccountUsageResponse) (model.AIProviderAccountUsageResponse, error) {
	env := s.EnvironmentFor("manus", model.ProxyUsage)
	hasAPIKey := effectiveValue(env, "MANUS_API_KEY_FILE") != "" || effectiveValue(env, "MANUS_API_KEY") != ""
	rawJWT := strings.TrimSpace(state.SessionJWT)
	hasJWT := rawJWT != ""
	if !hasAPIKey && !hasJWT {
		return result, fmt.Errorf("%w: configure the Manus API key or session JWT first", ErrInvalid)
	}

	var (
		sessionJWT string
		jwtClaims  manusJWTClaims
		costErr    error
	)
	if hasJWT {
		var err error
		sessionJWT, jwtClaims, err = parseManusSessionJWT(rawJWT)
		if err != nil {
			costErr = err
			hasJWT = false
		}
	}

	var bin string
	var apiKeyErr error
	if hasAPIKey {
		var err error
		bin, err = executil.LookPath("manus-acp")
		if err != nil {
			apiKeyErr = fmt.Errorf("find manus-acp for account usage: %w", err)
			if !hasJWT {
				if costErr != nil {
					return result, errors.Join(apiKeyErr, costErr)
				}
				return result, apiKeyErr
			}
		}
	}

	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()

	read := func(out any, args ...string) error {
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = executil.AIProviderEnv(cmd, env)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		data, err := cmd.Output()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			msg := strings.TrimSpace(stderr.String())
			msg = redactSecret(msg, effectiveValue(env, "MANUS_API_KEY"))
			msg = redactSecret(msg, sessionJWT)
			if strings.Contains(msg, "flag provided but not defined") {
				return fmt.Errorf("upgrade manus-acp to use %s", args[0])
			}
			return fmt.Errorf("manus-acp %s: %w %s", args[0], err, msg)
		}
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("decode manus-acp %s: %w", args[0], err)
		}
		return nil
	}

	var user struct {
		ID    string `json:"user_id"`
		Name  string `json:"name"`
		Email string `json:"email"`
	}
	var wallet struct {
		Total *int64 `json:"total_credits"`
	}
	var history struct {
		Data []model.ManusCreditChange `json:"data"`
	}
	var internalCost *model.ManusInternalCost
	var userErr, walletErr, historyErr error
	var wg sync.WaitGroup
	ranCLI := hasAPIKey && apiKeyErr == nil
	if ranCLI {
		wg.Go(func() { userErr = read(&user, "--account") })
		wg.Go(func() { walletErr = read(&wallet, "--usage") })
		wg.Go(func() { historyErr = read(&history, "--usage-history", "--limit", "10") })
	}
	if hasJWT {
		wg.Go(func() { internalCost, costErr = fetchManusInternalCost(ctx, env, sessionJWT, jwtClaims) })
	}
	wg.Wait()
	if s.snapshot("manus").Revision != state.Revision {
		return result, fmt.Errorf("%w while reading Manus usage, refresh again", ErrConflict)
	}
	if ranCLI && walletErr == nil && wallet.Total == nil {
		walletErr = errors.New("Manus did not return total_credits")
	}

	cliSucceeded := ranCLI && (walletErr == nil || userErr == nil || historyErr == nil)
	costSucceeded := costErr == nil && internalCost != nil
	if !cliSucceeded && !costSucceeded {
		if ranCLI && !hasJWT && costErr == nil {
			return result, walletErr
		}
		if !hasAPIKey && costErr != nil {
			return result, costErr
		}
		return result, errors.Join(apiKeyErr, walletErr, costErr)
	}

	result.Manus = &model.ManusAccountUsage{}
	if ranCLI && userErr == nil {
		result.Identity.Username, result.Identity.Email = user.Name, user.Email
		result.Manus.UserID = user.ID
	}
	if ranCLI && walletErr == nil {
		result.Balances = []model.AIProviderAccountBalance{{Currency: "credits", Total: strconv.FormatInt(*wallet.Total, 10)}}
	}
	if ranCLI && historyErr == nil {
		result.Manus.Changes = history.Data
	}
	if costSucceeded {
		result.Manus.InternalCost = internalCost
	}
	if result.Identity.Email == "" && jwtClaims.Email != "" {
		result.Identity.Email = jwtClaims.Email
	}
	if result.Manus.UserID == "" && jwtClaims.UserID != "" {
		result.Manus.UserID = jwtClaims.UserID
	}
	if err := errors.Join(apiKeyErr, userErr, walletErr, historyErr, costErr); err != nil {
		result.Manus.Warning = err.Error()
	}
	return result, nil
}
