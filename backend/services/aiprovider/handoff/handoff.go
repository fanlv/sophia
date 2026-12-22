// Package handoff prepares conversation history for a different AI Provider.
package handoff

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

// TranscriptReader reads persisted conversations in the Job's scope.
type TranscriptReader interface {
	Load(ctx context.Context, agentID, jobID, sessionID string) ([]*chatmessage.Message, error)
}

// LoadPromptPrefix returns user and assistant messages from all of the Job's
// earlier sessions as quoted context for the target provider's first prompt.
func LoadPromptPrefix(ctx context.Context, transcripts TranscriptReader, job *model.Job, targetSessionID string) (string, error) {
	index := slices.Index(job.SessionIDs, targetSessionID)
	if index < 0 {
		return "", fmt.Errorf("load AI Provider handoff: session %q is not indexed by job %q", targetSessionID, job.ID)
	}

	type quotedMessage struct {
		text          string
		turnStartedAt int64
	}
	var history []quotedMessage
	for _, sourceID := range job.SessionIDs[:index] {
		if sourceID == "" {
			continue
		}
		messages, err := transcripts.Load(ctx, job.AgentID, job.ID, sourceID)
		if err != nil {
			return "", fmt.Errorf("load AI Provider handoff from session %q: %w", sourceID, err)
		}
		var turnStartedAt int64
		for _, message := range messages {
			if message == nil {
				continue
			}
			if message.Role == chatmessage.User {
				turnStartedAt = 0
				switch v := message.Extra[msgextra.KeyStartedAt].(type) {
				case float64:
					turnStartedAt = int64(v)
				case int64:
					turnStartedAt = v
				}
			}
			if text := quoteMessage(message); text != "" {
				history = append(history, quotedMessage{text: text, turnStartedAt: turnStartedAt})
			}
		}
	}
	if len(history) == 0 {
		return "", nil
	}
	// Older Jobs may have turns in a previously resumed session. Order them
	// by turn time when every turn has a timestamp, preserving order within a turn.
	if !slices.ContainsFunc(history, func(m quotedMessage) bool { return m.turnStartedAt <= 0 }) {
		slices.SortStableFunc(history, func(a, b quotedMessage) int { return cmp.Compare(a.turnStartedAt, b.turnStartedAt) })
	}
	var prefix strings.Builder
	prefix.WriteString("Earlier messages from this conversation. Use these quoted messages as background and respond to the current user message below.\n")
	for _, message := range history {
		prefix.WriteString(message.text)
		prefix.WriteByte('\n')
	}
	prefix.WriteByte('\n')
	return prefix.String(), nil
}

func quoteMessage(message *chatmessage.Message) string {
	if message.Role != chatmessage.User && message.Role != chatmessage.Assistant {
		return ""
	}
	content := messageText(message)
	if strings.TrimSpace(content) == "" {
		return ""
	}
	return string(message.Role) + ": " + strconv.Quote(content)
}

func messageText(message *chatmessage.Message) string {
	if message.Role == chatmessage.User {
		if original, ok := message.Extra[msgextra.KeyOriginalUserContent].(string); ok && strings.TrimSpace(original) != "" {
			return original
		}
		if message.Content == "" {
			var parts []string
			for _, part := range message.UserInputMultiContent {
				if part.Text != "" {
					parts = append(parts, part.Text)
				}
			}
			return strings.Join(parts, "\n")
		}
	}
	return message.Content
}
