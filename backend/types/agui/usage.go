package agui

import "github.com/fanlv/sophia/backend/types/chatmessage"

// PromptUsage is the provider-reported token consumption for one completed
// prompt invocation. Unlike OnTokenUsage, which is a live context-window
// gauge, these values are suitable for additive usage statistics. Optional ACP
// categories use pointers so an absent value is not confused with a reported
// zero.
type PromptUsage struct {
	InputTokens       int64
	OutputTokens      int64
	TotalTokens       int64
	CachedReadTokens  *int64
	CachedWriteTokens *int64
	ThoughtTokens     *int64
	Partial           bool
	Models            []PromptModelUsage
}

// PromptModelUsage contains disjoint token channels for a model used during
// the prompt. Output includes reasoning and Input excludes cached tokens.
type PromptModelUsage struct {
	ModelID    string
	Input      int64
	Output     int64
	CacheRead  int64
	CacheWrite int64
	Reasoning  int64
	CostUSD    float64
}

// PromptUsageHandler is an optional extension implemented by consumers that
// need end-of-prompt accounting. It is deliberately not embedded in
// EventHandler so existing runners and lightweight test handlers remain
// source-compatible when an AI Provider does not expose terminal usage.
type PromptUsageHandler interface {
	OnPromptUsage(PromptUsage) error
}

// GenerationUsage measures generated tokens over the model's response windows.
type GenerationUsage struct {
	OutputTokens int64
	DurationMs   int64
	Estimated    bool
}

// TokensPerSecond returns zero for unusable samples, including bursts that
// are too short to plausibly account for the reported tokens.
func (u GenerationUsage) TokensPerSecond() float64 {
	if u.OutputTokens <= 0 || u.DurationMs <= 0 {
		return 0
	}
	const maxDecodeTokensPerSecond = 3_000
	rate := float64(u.OutputTokens) * 1000 / float64(u.DurationMs)
	if rate > maxDecodeTokensPerSecond {
		return 0
	}
	return rate
}

// RoundUsageReporter provides the interactive prompt's metrics once its output is closed.
type RoundUsageReporter interface {
	FinishRoundUsage(promptStartedAt, promptFinishedAt int64, nativeGeneration GenerationUsage) *chatmessage.RoundUsage
}
