package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	acpsdk "github.com/caelis-labs/acp-go-sdk"
	"github.com/fanlv/sophia/backend/types/model"
)

// ManusTaskMeta identifies the negotiated Manus prompt and result extension.
const (
	ManusTaskMeta = "io.github.fanlv.manus-acp/task"
	// ManusModelSelectionMeta identifies manus-acp support for per-turn
	// mainModelId / subModelId selection carried inside ManusTaskMeta.
	ManusModelSelectionMeta = "io.github.fanlv.manus-acp/modelSelection"
)

// Keep the original RPC error available to callers while surfacing the
// adapter's recovery instructions without the JSON-RPC envelope.
type manusError struct {
	cause  error
	detail string
}

func (e *manusError) Error() string { return e.detail }
func (e *manusError) Unwrap() error { return e.cause }

func manusRPCError(err error) error {
	var rpc *acpsdk.RequestError
	if !errors.As(err, &rpc) || rpc.Code != -32603 {
		return err
	}
	data, _ := rpc.Data.(map[string]any)
	// eino-contrib/acp uses originError. Older adapters used error.
	for _, key := range []string{"originError", "error"} {
		detail, _ := data[key].(string)
		if detail = strings.TrimSpace(detail); detail != "" && !strings.EqualFold(detail, "internal error") {
			return &manusError{cause: err, detail: fmt.Sprintf("%s (ACP %d)", detail, rpc.Code)}
		}
	}
	return err
}

func manusToolName(raw json.RawMessage) string {
	var tool struct {
		Name string `json:"name"`
		Meta struct {
			Name string `json:"io.github.fanlv.manus-acp/toolName"`
		} `json:"_meta"`
	}
	if json.Unmarshal(raw, &tool) != nil {
		return ""
	}
	if tool.Meta.Name != "" {
		return tool.Meta.Name
	}
	return tool.Name
}

type ManusConfirmationHandler func(context.Context, model.ManusConfirmation) (model.ManusDecision, error)

type ManusTurn struct {
	ProjectID   string                             `json:"projectId,omitempty"`
	Interactive bool                               `json:"interactive"`
	Outputs     []string                           `json:"outputs,omitempty"`
	MainModelID string                             `json:"mainModelId,omitempty"`
	SubModelID  string                             `json:"subModelId,omitempty"`
	Plan        func([]model.ManusPlanEntry) error `json:"-"`
	Confirm     ManusConfirmationHandler           `json:"-"`
}

// IsSync matches the adapter's standalone, text-only recovery command.
func (m *ManusTurn) IsSync(text string, files []PromptFile) bool {
	if m == nil || len(files) != 0 || !strings.HasPrefix(strings.TrimSpace(text), "/manus") {
		return false
	}
	fields := strings.Fields(text)
	return len(fields) == 2 && fields[0] == "/manus" && fields[1] == "sync"
}

func (c *Conn) ManusProjects(ctx context.Context) ([]model.ManusProject, error) {
	if !c.SupportsPromptExtension(ManusTaskMeta) {
		return nil, errors.New("upgrade manus-acp on this execution environment to list projects")
	}
	resp, err := acpsdk.SendRequest[struct {
		Projects []model.ManusProject `json:"projects"`
	}](c.conn, ctx, "_manus/projects", struct{}{})
	return resp.Projects, manusRPCError(err)
}

func (c *sdkClient) confirmManus(ctx context.Context, raw json.RawMessage) (any, *acpsdk.RequestError) {
	var req struct {
		SessionID SessionID `json:"sessionId"`
		model.ManusConfirmation
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		return nil, acpsdk.NewInvalidParams(err.Error())
	}
	c.mu.Lock()
	h := c.handlers[req.SessionID]
	var turn *ManusTurn
	if h != nil && h.h != nil {
		turn = h.manus
	}
	c.mu.Unlock()
	if turn == nil || !turn.Interactive || turn.Confirm == nil {
		return nil, acpsdk.NewInvalidParams("no active Manus prompt")
	}
	decision, err := turn.Confirm(ctx, req.ManusConfirmation)
	if err != nil {
		return nil, acpsdk.NewInvalidParams(err.Error())
	}
	return decision, nil
}

func (r PromptResult) ManusOutputs(names []string) (map[string]string, error) {
	var obj map[string]*string
	if len(r.Meta[ManusTaskMeta]) == 0 {
		return nil, errors.New("Manus did not return the requested structured output")
	}
	if err := json.Unmarshal(r.Meta[ManusTaskMeta], &obj); err != nil {
		return nil, fmt.Errorf("invalid Manus structured output: %w", err)
	}
	out := make(map[string]string, len(names))
	for _, key := range names {
		if obj[key] == nil {
			return nil, fmt.Errorf("Manus structured output missing string %q", key)
		}
		out[key] = *obj[key]
	}
	if len(obj) != len(out) {
		return nil, errors.New("unexpected Manus structured output fields")
	}
	return out, nil
}
