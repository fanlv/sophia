package job

import (
	"math"

	"github.com/fanlv/sophia/backend/pkg/tokenizer"
	"github.com/fanlv/sophia/backend/types/agui"
)

type generationWindow struct {
	firstOutputAt int64
	lastOutputAt  int64
	segments      []string
}

// ACP delivers text in batches. The first batch establishes a time baseline,
// and only text received after that baseline contributes to the measured span.
type generationTiming struct {
	window          generationWindow
	windows         []generationWindow
	firstBatchBytes int
}

func (t *generationTiming) addOutput(at int64, messageBytes int) {
	if t.window.firstOutputAt == 0 {
		t.window.firstOutputAt = at
	}
	t.window.lastOutputAt = max(t.window.lastOutputAt, at)
	if at <= t.window.firstOutputAt {
		t.firstBatchBytes = messageBytes
	}
}

func (t *generationTiming) endText(text string) {
	if len(text) > t.firstBatchBytes {
		t.window.segments = append(t.window.segments, text[t.firstBatchBytes:])
	}
	t.firstBatchBytes = 0
}

func (t *generationTiming) closeWindow() {
	if t.window.lastOutputAt > t.window.firstOutputAt && len(t.window.segments) > 0 {
		t.windows = append(t.windows, t.window)
	}
	t.window = generationWindow{}
}

func (t *generationTiming) tokensPerSecond(promptStartedAt, promptFinishedAt int64, native agui.GenerationUsage) (*int, bool) {
	if rate := native.TokensPerSecond(); rate > 0 {
		speed := int(math.Round(rate))
		return &speed, native.Estimated
	}
	if promptStartedAt <= 0 || promptFinishedAt <= promptStartedAt {
		return nil, false
	}

	t.closeWindow()
	var streamed agui.GenerationUsage
	for _, window := range t.windows {
		if window.firstOutputAt < promptStartedAt || window.lastOutputAt > promptFinishedAt {
			continue
		}
		sample := agui.GenerationUsage{DurationMs: window.lastOutputAt - window.firstOutputAt}
		for _, segment := range window.segments {
			sample.OutputTokens += int64(tokenizer.TextTokenCounter(segment))
		}
		if sample.TokensPerSecond() > 0 {
			streamed.OutputTokens += sample.OutputTokens
			streamed.DurationMs += sample.DurationMs
		}
	}
	if rate := streamed.TokensPerSecond(); rate > 0 {
		speed := int(math.Round(rate))
		return &speed, true
	}
	return nil, false
}
