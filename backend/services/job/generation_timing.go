package job

import (
	"math"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/services/usagestats"
	"github.com/fanlv/sophia/backend/types/agui"
)

type generationWindow struct {
	requestStartedAt int64
	firstOutputAt    int64
	lastOutputAt     int64
}

// ACP reports output fragments and tool activity. Split the observable
// output windows at tool boundaries without using tool results as output.
type generationTiming struct {
	window         generationWindow
	windows        []generationWindow
	pendingTools   map[string]struct{}
	reasoningChars int
}

func (t *generationTiming) addOutput(at int64) {
	if t.window.firstOutputAt == 0 {
		t.window.firstOutputAt = at
	}
	t.window.lastOutputAt = max(t.window.lastOutputAt, at)
}

func (t *generationTiming) addText(at int64, content string, reasoning bool) {
	t.addOutput(at)
	if reasoning {
		t.reasoningChars += utf8.RuneCountInString(content)
	}
}

func (t *generationTiming) startTool(id string, at int64) {
	if id == "" {
		return
	}
	if len(t.pendingTools) == 0 {
		t.addOutput(at)
	}
	if t.pendingTools == nil {
		t.pendingTools = make(map[string]struct{})
	}
	t.pendingTools[id] = struct{}{}
}

func (t *generationTiming) endTool(id string, at int64) {
	if _, pending := t.pendingTools[id]; !pending {
		return
	}
	delete(t.pendingTools, id)
	t.closeWindow()
	if len(t.pendingTools) == 0 {
		t.window.requestStartedAt = at
	}
}

func (t *generationTiming) closeWindow() {
	if t.window.firstOutputAt > 0 {
		t.windows = append(t.windows, t.window)
	}
	t.window = generationWindow{}
}

func (t *generationTiming) tokensPerSecond(promptStartedAt, promptFinishedAt int64, native agui.GenerationUsage, usage *usagestats.Accumulator) (*int, bool) {
	if speed := roundGenerationSpeed(native.OutputTokens, native.DurationMs); speed != nil {
		return speed, false
	}
	if promptStartedAt <= 0 || promptFinishedAt <= promptStartedAt {
		return nil, false
	}
	output, reasoning := usage.GenerationTokens()
	if output <= 0 {
		return nil, false
	}

	t.closeWindow()
	var decodeMillis, requestMillis int64
	for i, window := range t.windows {
		if window.firstOutputAt < promptStartedAt || window.firstOutputAt > promptFinishedAt {
			continue
		}
		start := window.requestStartedAt
		if i == 0 && start == 0 {
			start = promptStartedAt
		}
		if start < promptStartedAt || start > window.firstOutputAt {
			start = window.firstOutputAt
		}
		last := min(window.lastOutputAt, promptFinishedAt)
		request := last - start
		decode := last - window.firstOutputAt
		if decode == 0 {
			decode = request
		}
		decodeMillis += decode
		requestMillis += request
	}
	if reasoning > t.reasoningChars || float64(output)*1000 > float64(decodeMillis)*agui.MaxDecodeTokensPerSecond {
		decodeMillis = requestMillis
	}
	// A burst can still be too short after widening the estimated window.
	if float64(output)*1000 > float64(decodeMillis)*agui.MaxDecodeTokensPerSecond {
		return nil, false
	}
	speed := roundGenerationSpeed(int64(output), decodeMillis)
	return speed, speed != nil
}

func roundGenerationSpeed(tokens, durationMs int64) *int {
	if tokens <= 0 || durationMs <= 0 {
		return nil
	}
	speed := math.Round(float64(tokens) * 1000 / float64(durationMs))
	if speed >= float64(int(^uint(0)>>1)) {
		return nil
	}
	rounded := int(speed)
	return &rounded
}
