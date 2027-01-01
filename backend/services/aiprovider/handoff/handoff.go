// Package handoff prepares conversation history for a different AI Provider.
package handoff

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/fanlv/sophia/backend/services/session"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

// TranscriptReader reads persisted conversations in the Job's scope.
type TranscriptReader interface {
	Load(ctx context.Context, agentID, jobID, sessionID string) ([]*chatmessage.Message, error)
}

// PrepareInput resolves attachment paths for the target before quoting the input.
type PrepareInput func(ctx context.Context, text string, message *chatmessage.Message, historical bool) (string, error)

type transcriptReference struct {
	sessionID string
	messageID string
}

type replyTarget struct {
	number    int
	inHistory bool
}

type userInput struct {
	message *chatmessage.Message
	text    string
	quote   string
	target  *replyTarget
}

type historyMessage struct {
	role          chatmessage.Role
	text          string
	turnStartedAt int64
	sessionOrder  int
	targets       [2]*replyTarget
}

// LoadPrompt builds the first prompt for the target provider with earlier
// sessions as context. A quoted reply can point directly to that history.
func LoadPrompt(ctx context.Context, transcripts TranscriptReader, job *model.Job, targetSessionID string,
	userMessages []*chatmessage.Message, prepareInput PrepareInput,
) (string, error) {
	index := slices.Index(job.SessionIDs, targetSessionID)
	if index < 0 {
		return "", fmt.Errorf("load AI Provider handoff: session %q is not indexed by job %q", targetSessionID, job.ID)
	}

	inputs, targets := currentInputs(userMessages)
	if prepareInput != nil {
		for i := range inputs {
			var err error
			inputs[i].text, err = prepareInput(ctx, inputs[i].text, inputs[i].message, false)
			if err != nil {
				return "", err
			}
		}
	}
	targetOrder := slices.Index(job.SessionTimeline, targetSessionID) + 1
	history, err := loadHistory(ctx, transcripts, job, job.SessionIDs[:index], targetOrder, targets, prepareInput)
	if err != nil {
		return "", err
	}
	if len(history) == 0 && len(targets) == 0 {
		return "", nil
	}

	var prompt strings.Builder
	if len(history) != 0 {
		prompt.WriteString("Earlier messages from this conversation. Use these quoted messages as background and respond to the current user message below.\n")
		for _, message := range history {
			fmt.Fprintf(&prompt, "%s: %s", message.role, strconv.Quote(message.text))
			for _, target := range message.targets {
				if target != nil {
					fmt.Fprintf(&prompt, " [reply target %d]", target.number)
					target.inHistory = true
				}
			}
			prompt.WriteByte('\n')
		}
		prompt.WriteByte('\n')
	}
	for i, input := range inputs {
		if i != 0 {
			prompt.WriteByte('\n')
			if len(targets) == 0 {
				prompt.WriteString(input.text)
				continue
			}
			prompt.WriteByte('\n')
		}
		if input.target != nil && input.target.inHistory {
			fmt.Fprintf(&prompt, "The user is replying to [reply target %d] above.\n", input.target.number)
		} else if input.quote != "" {
			fmt.Fprintf(&prompt, "Message quoted by the user:\n%s\n\n", strconv.Quote(input.quote))
		}
		prompt.WriteString("User message:\n")
		prompt.WriteString(input.text)
	}
	return prompt.String(), nil
}

func currentInputs(messages []*chatmessage.Message) ([]userInput, map[transcriptReference]*replyTarget) {
	inputs := make([]userInput, 0, len(messages))
	targets := make(map[transcriptReference]*replyTarget)
	for _, message := range messages {
		if message == nil {
			continue
		}
		text := message.Text()
		if text == "" {
			continue
		}
		input := userInput{message: message, text: text}
		if replyTo, _ := message.Extra[msgextra.KeyReplyTo].(string); replyTo != "" {
			sessionID, _ := message.Extra[msgextra.KeyReplyToSessionID].(string)
			ref := transcriptReference{sessionID, replyTo}
			if targets[ref] == nil {
				targets[ref] = &replyTarget{number: len(targets) + 1}
			}
			input.target = targets[ref]
			input.text, input.quote = splitReplyQuote(message, text)
		}
		inputs = append(inputs, input)
	}
	return inputs, targets
}

func loadHistory(ctx context.Context, transcripts TranscriptReader, job *model.Job, sessionIDs []string,
	targetOrder int, targets map[transcriptReference]*replyTarget, prepareInput PrepareInput,
) ([]historyMessage, error) {
	var history []historyMessage
	for _, sourceID := range sessionIDs {
		if sourceID == "" {
			continue
		}
		messages, err := transcripts.Load(ctx, job.AgentID, job.ID, sourceID)
		if err != nil {
			return nil, fmt.Errorf("load AI Provider handoff from session %q: %w", sourceID, err)
		}
		var turnStartedAt int64
		firstOrder := slices.Index(job.SessionTimeline, sourceID) + 1
		turnTarget := targets[transcriptReference{sourceID, model.GroupChatReplyID(sourceID, "")}]
		for position, message := range messages {
			if message == nil || (message.Role != chatmessage.User && message.Role != chatmessage.Assistant) {
				continue
			}
			order := cmp.Or(int(session.HistoryInt64(message.Extra[msgextra.KeySessionOrder])), firstOrder)
			if targetOrder > 0 && order >= targetOrder {
				continue
			}
			id := message.TranscriptID(sourceID, int64(position))
			entry := historyMessage{role: message.Role, sessionOrder: order}
			entry.targets[0] = targets[transcriptReference{sourceID, id}]
			if message.Role == chatmessage.User {
				turnTarget = targets[transcriptReference{sourceID, model.GroupChatReplyID(sourceID, id)}]
				turnStartedAt = 0
				switch v := message.Extra[msgextra.KeyStartedAt].(type) {
				case float64:
					turnStartedAt = int64(v)
				case int64:
					turnStartedAt = v
				}
			} else {
				entry.targets[1] = turnTarget
			}
			entry.text = historyText(message)
			if strings.TrimSpace(entry.text) == "" {
				continue
			}
			if prepareInput != nil && message.Role == chatmessage.User {
				entry.text, err = prepareInput(ctx, entry.text, message, true)
				if err != nil {
					return nil, fmt.Errorf("prepare AI Provider handoff from session %q: %w", sourceID, err)
				}
			}
			entry.turnStartedAt = turnStartedAt
			history = append(history, entry)
		}
	}
	if targetOrder > 0 {
		slices.SortStableFunc(history, func(a, b historyMessage) int { return cmp.Compare(a.sessionOrder, b.sessionOrder) })
	} else if !slices.ContainsFunc(history, func(m historyMessage) bool { return m.turnStartedAt <= 0 }) {
		slices.SortStableFunc(history, func(a, b historyMessage) int { return cmp.Compare(a.turnStartedAt, b.turnStartedAt) })
	}
	return history, nil
}

func historyText(message *chatmessage.Message) string {
	if message.Role == chatmessage.Assistant {
		return message.Content
	}
	// The persisted provider input includes the attachment references alongside
	// the original text. Strip only the generated reply quote.
	text, _ := splitReplyQuote(message, message.Text())
	if text == "" {
		text, _ = message.Extra[msgextra.KeyOriginalUserContent].(string)
	}
	return text
}

// splitReplyQuote removes only the quote generated by RequestMessage. Matching
// the suffix preserves attachment prompts and any Markdown the user typed.
func splitReplyQuote(message *chatmessage.Message, text string) (string, string) {
	quote, _ := message.Extra[msgextra.KeyQuote].(string)
	original, ok := message.Extra[msgextra.KeyOriginalUserContent].(string)
	if quote == "" || !ok {
		return text, ""
	}
	withQuote := model.RequestMessage{Quote: quote, Content: original}.AIProviderContent()
	if prefix, found := strings.CutSuffix(text, withQuote); found {
		return prefix + original, quote
	}
	return text, ""
}
