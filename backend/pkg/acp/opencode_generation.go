package acp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/agui"
)

type openCodeMessage struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	Time struct {
		Created    int64  `json:"created"`
		FirstToken *int64 `json:"firstToken"`
		Streamed   *int64 `json:"streamed"`
	} `json:"time"`
	Tokens *struct {
		Output    int64 `json:"output"`
		Reasoning int64 `json:"reasoning"`
	} `json:"tokens"`
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

func (c *Conn) OpenCodeUsesSessionAPI() bool {
	version := strings.TrimPrefix(c.agentVersion, "v")
	major, _, _ := strings.Cut(version, ".")
	number, _ := strconv.Atoi(major)
	return number >= 2 || version == "local"
}

// OpenCodeGeneration reads native timings from the local OpenCode service.
// Scan the prompt window in reverse and require a single matching user message.
func (c *Conn) OpenCodeGeneration(ctx context.Context, sessionID SessionID, userMessageID string, startedAt, finishedAt time.Time) (agui.GenerationUsage, error) {
	if c.cmd == nil || !c.OpenCodeUsesSessionAPI() || !openCodeID(string(sessionID), "ses_") {
		return agui.GenerationUsage{}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	path := "/api/session/" + string(sessionID) + "/message"
	query := url.Values{"order": {"desc"}, "limit": {"32"}}
	start := startedAt.UnixMilli()
	end := finishedAt.UnixMilli()
	var usage agui.GenerationUsage
	var foundUser, foundStep bool

	for {
		var page struct {
			Data   []openCodeMessage `json:"data"`
			Cursor struct {
				Next string `json:"next"`
			} `json:"cursor"`
		}
		cmd := executil.CommandContext(ctx, c.program, "api", "get", path+"?"+query.Encode())
		cmd.Dir = c.cmd.Dir
		cmd.Env = c.cmd.Env
		cmd.WaitDelay = 500 * time.Millisecond
		out, err := cmd.Output()
		if err != nil {
			return agui.GenerationUsage{}, fmt.Errorf("read OpenCode session messages: %w", err)
		}
		if err := json.Unmarshal(out, &page); err != nil {
			return agui.GenerationUsage{}, fmt.Errorf("decode OpenCode session messages: %w", err)
		}

		done := false
		for _, message := range page.Data {
			if message.Time.Created > end {
				continue
			}
			if message.Time.Created < start || (message.Type == "idle" && foundUser) {
				done = true
				break
			}
			switch message.Type {
			case "user":
				if foundUser || (userMessageID != "" && message.ID != userMessageID) {
					return agui.GenerationUsage{}, nil
				}
				foundUser = true
			case "assistant":
				if foundUser || message.Time.Streamed == nil {
					return agui.GenerationUsage{}, nil
				}
				foundStep = true
				step := message.generationUsage()
				usage.OutputTokens += step.OutputTokens
				usage.DurationMs += step.DurationMs
			case "idle":
				if foundStep {
					return agui.GenerationUsage{}, nil
				}
			}
		}
		next := page.Cursor.Next
		if done || len(page.Data) == 0 || next == "" {
			if foundUser && foundStep {
				return usage, nil
			}
			return agui.GenerationUsage{}, nil
		}
		if query.Get("cursor") == next {
			return agui.GenerationUsage{}, nil
		}
		query.Del("order")
		query.Set("cursor", next)
	}
}

func (m openCodeMessage) generationUsage() agui.GenerationUsage {
	var output, reasoning int64
	if m.Tokens != nil {
		output, reasoning = m.Tokens.Output, m.Tokens.Reasoning
	}
	tokens := output + reasoning
	streamed := *m.Time.Streamed
	duration := max(0, streamed-m.Time.Created)
	if m.Time.FirstToken != nil && !m.hiddenReasoning(reasoning) {
		decode := max(0, streamed-*m.Time.FirstToken)
		if float64(tokens)*1000 <= float64(decode)*agui.MaxDecodeTokensPerSecond {
			duration = decode
		}
	}
	return agui.GenerationUsage{OutputTokens: tokens, DurationMs: duration}
}

func (m openCodeMessage) hiddenReasoning(reasoning int64) bool {
	if reasoning <= 0 || m.Content == nil {
		return false
	}
	var visible int64
	for _, part := range m.Content {
		if part.Type == "reasoning" {
			for _, char := range part.Text {
				visible += int64(utf16.RuneLen(char))
			}
		}
	}
	return visible < reasoning
}
