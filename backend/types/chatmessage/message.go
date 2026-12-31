// Package chatmessage defines the records stored in Sophia's chat history.
package chatmessage

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/fanlv/sophia/backend/types/msgextra"
)

type Role string

const (
	System    Role = "system"
	User      Role = "user"
	Assistant Role = "assistant"
	Tool      Role = "tool"
)

// Message uses the existing messages.jsonl field names. Legacy content and
// model metadata pass through history rewrites as JSON.
type Message struct {
	Role                     Role              `json:"role"`
	Content                  string            `json:"content"`
	MultiContent             []json.RawMessage `json:"multi_content,omitempty"`
	UserInputMultiContent    []InputPart       `json:"user_input_multi_content,omitempty"`
	AssistantGenMultiContent []json.RawMessage `json:"assistant_output_multi_content,omitempty"`
	Name                     string            `json:"name,omitempty"`
	ToolCalls                []ToolCall        `json:"tool_calls,omitempty"`
	ToolCallID               string            `json:"tool_call_id,omitempty"`
	ToolName                 string            `json:"tool_name,omitempty"`
	ResponseMeta             json.RawMessage   `json:"response_meta,omitempty"`
	ReasoningContent         string            `json:"reasoning_content,omitempty"`
	RoundUsage               *RoundUsage       `json:"round_usage,omitempty"`
	Extra                    map[string]any    `json:"extra,omitempty"`
}

// SessionCost holds the ACP cumulative amount and any known turn increment.
type SessionCost struct {
	Amount   float64  `json:"amount"`
	Currency string   `json:"currency"`
	Delta    *float64 `json:"delta,omitempty"`
}

// RoundUsage describes a completed prompt and is stored after its transcript rows.
type RoundUsage struct {
	Cost                     *SessionCost `json:"cost,omitempty"`
	ProviderAccountID        string       `json:"providerAccountId,omitempty"`
	ID                       string       `json:"id"`
	StartedAt                int64        `json:"startedAt"`
	FinishedAt               int64        `json:"finishedAt"`
	TotalTokens              int          `json:"totalTokens"`
	Estimated                bool         `json:"estimated"`
	TokensPerSecond          *int         `json:"tokensPerSecond,omitempty"`
	TokensPerSecondEstimated bool         `json:"tokensPerSecondEstimated,omitempty"`
}

type ToolCall struct {
	Index    *int           `json:"index,omitempty"`
	ID       string         `json:"id"`
	Type     string         `json:"type"`
	Function FunctionCall   `json:"function"`
	Extra    map[string]any `json:"extra,omitempty"`
}

type FunctionCall struct {
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"`
}

type PartType string

const (
	TextPart  PartType = "text"
	ImagePart PartType = "image_url"
	FilePart  PartType = "file_url"
)

type InputPart struct {
	Type             PartType        `json:"type"`
	Text             string          `json:"text,omitempty"`
	Image            *InputImage     `json:"image,omitempty"`
	Audio            json.RawMessage `json:"audio,omitempty"`
	Video            json.RawMessage `json:"video,omitempty"`
	File             *InputFile      `json:"file,omitempty"`
	ToolSearchResult json.RawMessage `json:"tool_search_result,omitempty"`
	Extra            map[string]any  `json:"extra,omitempty"`
}

type Media struct {
	URL        *string        `json:"url,omitempty"`
	Base64Data *string        `json:"base64data,omitempty"`
	MIMEType   string         `json:"mime_type,omitempty"`
	Extra      map[string]any `json:"extra,omitempty"`
}

type InputImage struct {
	Media
	Detail string `json:"detail,omitempty"`
}

type InputFile struct {
	Media
	Name string `json:"name,omitempty"`
}

// TranscriptID identifies a stored message in its session's history.
func (m *Message) TranscriptID(sessionID string, position int64) string {
	if id, _ := m.Extra[msgextra.KeyMsgID].(string); id != "" {
		return id
	}
	return fmt.Sprintf("%s:msg_%d", sessionID, position)
}

// Text returns the stored text, falling back to text in multipart input.
func (m *Message) Text() string {
	if m.Content != "" {
		return m.Content
	}
	var parts []string
	for _, part := range m.UserInputMultiContent {
		if part.Text != "" {
			parts = append(parts, part.Text)
		}
	}
	return strings.Join(parts, "\n")
}

func UserMessage(content string) *Message {
	return &Message{Role: User, Content: content}
}

func AssistantMessage(content string, toolCalls []ToolCall) *Message {
	return &Message{Role: Assistant, Content: content, ToolCalls: toolCalls}
}
