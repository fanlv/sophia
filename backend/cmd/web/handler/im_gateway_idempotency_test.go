package handler

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/fanlv/sophia/backend/pkg/messaging"
	"github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/agui"
	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
)

type imIdempotencyRunner struct {
	calls     atomic.Int32
	overrides chan model.SessionOverrides
}

func (r *imIdempotencyRunner) InitSession(_ context.Context, _ string, overrides *model.SessionOverrides) (string, error) {
	r.overrides <- *overrides
	return "session-im", nil
}

func (r *imIdempotencyRunner) RunIteration(context.Context, string, []*chatmessage.Message, agui.EventHandler) error {
	r.calls.Add(1)
	return nil
}

func (*imIdempotencyRunner) SessionModelID(string) string { return "" }

func TestIMFirstMessageRedeliveryReusesJobAndRunsAIProviderOnce(t *testing.T) {
	t.Setenv("LOCAL_MEMORY", t.TempDir())
	ws := &model.AgentSummary{
		ID: "agent-im", Workdir: t.TempDir(), DefaultAIProvider: "codex",
		DefaultModel: "model-1", DefaultThoughtLevel: "high",
	}
	agents := &createJobAgentService{agent: ws}
	jobs, err := job.NewService()
	if err != nil {
		t.Fatalf("job.NewService: %v", err)
	}
	gateway := &imGateway{h: &Handler{
		agentService:      agents,
		jobService:        jobs,
		recentDirsService: createJobRecentDirsService{},
	}}
	msg := &messaging.Message{Platform: messaging.PlatformLark, ChatID: "chat-1", MessageID: "msg-1", Content: "hello"}
	first, err := gateway.resolveJob(context.Background(), msg, nil, ws.ID, nil)
	if err != nil {
		t.Fatalf("first resolveJob: %v", err)
	}
	// A redelivery can arrive before the mapping was saved and after the role changed.
	second, err := gateway.resolveJob(context.Background(), msg, nil, "another-agent", nil)
	if err != nil {
		t.Fatalf("redelivery resolveJob: %v", err)
	}
	if first.ID == "" || first.ID != second.ID {
		t.Fatalf("redelivery jobs=(%q,%q), want same non-empty ID", first.ID, second.ID)
	}
	if got, want := first.CreationClientMessageID, imCreateJobClientMessageID(msg); got != want {
		t.Fatalf("creation clientMessageId=%q, want %q", got, want)
	}
	listed, _, _, _ := jobs.ListByAgentPaged(ws.ID, "", 10, false)
	if len(listed) != 1 || listed[0].ID != first.ID {
		t.Fatalf("listed Jobs = %+v, want only %q", listed, first.ID)
	}

	opts := &job.SendMessageOptions{
		ClientMessageID: imClientMessageID(msg),
		Messages:        []*chatmessage.Message{chatmessage.UserMessage(msg.Content)},
	}
	runner := &imIdempotencyRunner{overrides: make(chan model.SessionOverrides, 1)}
	firstSend, err := jobs.SendMessage(context.Background(), first.ID, runner, opts)
	if err != nil || !firstSend.Started() {
		t.Fatalf("first SendMessage=(%#v,%v), want started", firstSend, err)
	}
	select {
	case overrides := <-runner.overrides:
		if overrides.AIProviderType != ws.DefaultAIProvider || overrides.ModelID != ws.DefaultModel || overrides.ACPThoughtLevel != ws.DefaultThoughtLevel {
			t.Fatalf("session did not inherit the Agent configuration: %+v", overrides)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for the first IM session")
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		receipt, found, lookupErr := jobs.LookupMessage(first.ID, opts)
		if lookupErr != nil {
			t.Fatalf("LookupMessage: %v", lookupErr)
		}
		if found && receipt.State == model.ClientMessageStateCompleted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for completed receipt: found=%t receipt=%#v", found, receipt)
		}
		time.Sleep(time.Millisecond)
	}
	duplicate, err := jobs.SendMessage(context.Background(), second.ID, runner, opts)
	if err != nil || duplicate.Disposition != job.SendMessageDuplicate {
		t.Fatalf("redelivery SendMessage=(%#v,%v), want duplicate", duplicate, err)
	}
	if got := runner.calls.Load(); got != 1 {
		t.Fatalf("AI Provider executions=%d, want 1", got)
	}
}
