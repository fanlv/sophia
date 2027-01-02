package usagestats

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

const (
	modelPricingURL           = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
	modelPricingAPI           = "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main"
	modelPricingTimeout       = 90 * time.Second
	modelPricingFallbackDelay = 4 * time.Second
	modelPricingTTL           = 24 * time.Hour
)

type modelRate struct {
	Provider   string   `json:"litellm_provider,omitempty"`
	Input      *float64 `json:"input_cost_per_token,omitempty"`
	Output     *float64 `json:"output_cost_per_token,omitempty"`
	CacheRead  *float64 `json:"cache_read_input_token_cost,omitempty"`
	CacheWrite *float64 `json:"cache_creation_input_token_cost,omitempty"`
}

type modelRates map[string]modelRate

type pricingCatalog struct {
	client     *http.Client
	mu         sync.Mutex
	rates      modelRates
	retryAfter time.Time
	refreshing bool
	err        error
}

func (s *pricingCatalog) load(ctx context.Context) (modelRates, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.refreshing {
		return s.rates, true, nil
	}
	if s.retryAfter.IsZero() {
		rates, updatedAt, err := readModelPricingCache()
		if err == nil {
			s.rates = rates
			s.retryAfter = updatedAt.Add(modelPricingTTL)
		} else if !errors.Is(err, os.ErrNotExist) {
			logger.Warnf(ctx, "[usagestats] read model pricing cache: %v", err)
		}
	}
	if !time.Now().Before(s.retryAfter) && ctx.Err() == nil {
		s.refreshing = true
		go s.refresh(ctx)
		return s.rates, true, nil
	}
	return s.rates, false, s.err
}

func (s *pricingCatalog) refresh(ctx context.Context) {
	rates, err := downloadModelRates(ctx, s.client)
	if err == nil {
		if cacheErr := saveModelPricingCache(rates); cacheErr != nil {
			logger.Warnf(ctx, "[usagestats] save model pricing cache: %v", cacheErr)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.refreshing = false
	s.err = err
	if err != nil {
		s.retryAfter = time.Now().Add(time.Minute)
		return
	}
	s.rates = rates
	s.retryAfter = time.Now().Add(modelPricingTTL)
}

func readModelPricingCache() (modelRates, time.Time, error) {
	file, err := typepath.ModelPricingCacheFile()
	if err != nil {
		return nil, time.Time{}, err
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, time.Time{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, time.Time{}, err
	}
	rates, err := decodeModelRates(f)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("decode %s: %w", file, err)
	}
	return rates, info.ModTime(), nil
}

func saveModelPricingCache(rates modelRates) error {
	file, err := typepath.ModelPricingCacheFile()
	if err != nil {
		return err
	}
	data, err := json.Marshal(rates)
	if err != nil {
		return err
	}
	return repository.AtomicWriteFile(file, data, 0o600)
}

func downloadModelRates(ctx context.Context, client *http.Client) (modelRates, error) {
	ctx, cancel := context.WithTimeout(ctx, modelPricingTimeout)
	defer cancel()
	type result struct {
		rates modelRates
		err   error
	}
	results := make(chan result, 2)
	fetch := func(url, accept string) {
		rates, err := fetchModelRates(ctx, client, url, accept)
		results <- result{rates, err}
	}
	go fetch(modelPricingURL, "application/json")
	backupDelay := time.NewTimer(modelPricingFallbackDelay)
	defer backupDelay.Stop()
	pending := 2
	var err error
	select {
	case primary := <-results:
		if primary.err == nil {
			return primary.rates, nil
		}
		pending--
		err = primary.err
	case <-backupDelay.C:
	}
	go fetch(modelPricingAPI, "application/vnd.github.raw+json")
	for range pending {
		result := <-results
		if result.err == nil {
			return result.rates, nil
		}
		err = errors.Join(err, result.err)
	}
	return nil, err
}

func fetchModelRates(ctx context.Context, client *http.Client, url, accept string) (modelRates, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", accept)
	reply, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer reply.Body.Close()
	if reply.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GET %s: %s", url, reply.Status)
	}
	rates, err := decodeModelRates(reply.Body)
	if err != nil {
		return nil, fmt.Errorf("decode model prices from %s: %w", url, err)
	}
	return rates, nil
}

func decodeModelRates(r io.Reader) (modelRates, error) {
	var rates modelRates
	if err := json.NewDecoder(io.LimitReader(r, 32<<20)).Decode(&rates); err != nil {
		return nil, err
	}
	if len(rates) == 0 {
		return nil, errors.New("model price list is empty")
	}
	return rates, nil
}

func (rates modelRates) price(aiProviderID, modelID string, usage UsageBreakdown, reportedUSD float64) *UsageCost {
	cost := rates.estimate(aiProviderID, modelID, usage)
	if reportedUSD <= 0 {
		return cost
	}
	if cost == nil {
		return &UsageCost{Total: reportedUSD, PricedTokens: usage.total()}
	}
	if cost.Total > 0 {
		factor := reportedUSD / cost.Total
		cost.Input *= factor
		cost.CacheRead *= factor
		cost.CacheWrite *= factor
		cost.Output *= factor
	}
	cost.Total = reportedUSD
	return cost
}

func (rates modelRates) estimate(aiProviderID, modelID string, usage UsageBreakdown) *UsageCost {
	modelID, _, _ = strings.Cut(strings.ToLower(strings.TrimSpace(modelID)), "[")
	prefix, name, qualified := strings.Cut(modelID, "/")
	if aiProviderID == "opencode" && (prefix == "opencode" || prefix == "opencode-go") && strings.HasSuffix(name, "-free") {
		return &UsageCost{CacheSavings: new(float64), PricedTokens: usage.total()}
	}
	if prefix == "opencode-go" {
		modelID = "opencode_go/" + name
	}
	rate, found := rates[modelID]
	if !found && qualified {
		// First-party route IDs may be qualified in an AI Provider but bare in
		// the catalog. Match the catalog provider before dropping a prefix.
		if alias, ok := rates[name]; ok && alias.Provider == prefix {
			rate = alias
		}
	} else if !found {
		switch aiProviderID {
		case "codex":
			rate = rates["openai/"+modelID]
		case "claude":
			rate = rates["anthropic/"+modelID]
		}
	}
	if rate.Input == nil || rate.Output == nil || *rate.Input < 0 || *rate.Output < 0 {
		return nil
	}
	read, write := *rate.Input, *rate.Input
	if rate.CacheRead != nil && *rate.CacheRead >= 0 {
		read = *rate.CacheRead
	}
	if rate.CacheWrite != nil && *rate.CacheWrite >= 0 {
		write = *rate.CacheWrite
	}
	savings := float64(usage.CacheRead) * (*rate.Input - read)
	out := &UsageCost{
		Input:        float64(usage.Input) * *rate.Input,
		CacheRead:    float64(usage.CacheRead) * read,
		CacheWrite:   float64(usage.CacheWrite) * write,
		Output:       float64(usage.Output) * *rate.Output,
		CacheSavings: &savings,
		PricedTokens: usage.total(),
	}
	out.Total = out.Input + out.CacheRead + out.CacheWrite + out.Output
	return out
}
