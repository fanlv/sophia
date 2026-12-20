// Package handoff prepares conversation history for a different AI Provider.
package handoff

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

const (
	maxBytes        = 16 * 1024
	maxMessageBytes = 2 * 1024
	maxMessages     = 24
	maxPages        = 8
	pageSize        = 32
)

// TranscriptReader reads persisted conversation pages in the Job's scope.
type TranscriptReader interface {
	LoadPage(ctx context.Context, agentID, jobID, sessionID string, beforeOffset, boundaryEndOffset int64, boundaryHash string, limit int) (*repository.MessagePage, error)
}

// LoadPromptPrefix returns recent user and assistant messages from the Job's
// earlier sessions as quoted context for the target provider's first prompt.
func LoadPromptPrefix(ctx context.Context, transcripts TranscriptReader, job *model.Job, targetSessionID string) (string, error) {
	index := slices.Index(job.SessionIDs, targetSessionID)
	if index < 0 {
		return "", fmt.Errorf("load AI Provider handoff: session %q is not indexed by job %q", targetSessionID, job.ID)
	}

	var excerpts []string
	var before, boundary int64
	var hash string
	size := 0
history:
	for pages := 0; index > 0 && pages < maxPages; pages++ {
		sourceID := job.SessionIDs[index-1]
		page, err := transcripts.LoadPage(ctx, job.AgentID, job.ID, sourceID, before, boundary, hash, pageSize)
		if err != nil {
			return "", fmt.Errorf("load AI Provider handoff from session %q: %w", sourceID, err)
		}
		for _, message := range slices.Backward(page.Messages) {
			excerpt := quoteMessage(message)
			if excerpt == "" {
				continue
			}
			size += len(excerpt) + 1
			if size > maxBytes {
				break history
			}
			excerpts = append(excerpts, excerpt)
			if len(excerpts) == maxMessages {
				break history
			}
		}
		if page.HasMore {
			before, boundary, hash = page.StartOffset, page.BoundaryEndOffset, page.BoundaryHash
		} else {
			index--
			before, boundary, hash = 0, 0, ""
		}
	}
	if len(excerpts) == 0 {
		return "", nil
	}
	slices.Reverse(excerpts)
	return "Recent messages from earlier in this conversation. Use these quoted excerpts as background and respond to the current user message below.\n" +
		strings.Join(excerpts, "\n") + "\n\n", nil
}

func quoteMessage(message *chatmessage.Message) string {
	if message == nil || (message.Role != chatmessage.User && message.Role != chatmessage.Assistant) {
		return ""
	}
	content := strings.TrimSpace(messageText(message))
	if content == "" {
		return ""
	}
	if len(content) > maxMessageBytes {
		start := len(content) - maxMessageBytes + len("…")
		for start < len(content) && !utf8.RuneStart(content[start]) {
			start++
		}
		content = "…" + content[start:]
	}
	return string(message.Role) + ": " + strconv.Quote(content)
}

func messageText(message *chatmessage.Message) string {
	if message.Role == chatmessage.User {
		if original, ok := message.Extra[msgextra.KeyOriginalUserContent].(string); ok {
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
