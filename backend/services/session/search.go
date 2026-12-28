package session

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

const (
	searchResultLimit    = 30
	searchPageSize       = 80
	MaxSearchQueryLength = 256
)

var ErrSearchPositionChanged = errors.New("search position is no longer available")

type SearchPosition struct {
	JobID     string `json:"jobId"`
	SessionID string `json:"sessionId"`
	MessageID string `json:"messageId"`
}

// SearchMessages walks recent Jobs first and each transcript from newest to
// oldest. It uses the same rows and byte offsets as paginated history so
// legacy messages without a stored ID can also be opened from search.
func SearchMessages(ctx context.Context, store TranscriptStore, jobs []*model.Job, query string, after *SearchPosition) ([]model.SessionMessageMatch, *SearchPosition, error) {
	query = strings.ToLower(strings.Join(strings.Fields(query), " "))
	results := make([]model.SessionMessageMatch, 0, searchResultLimit)
	if query == "" {
		return results, nil, nil
	}
	slices.SortFunc(jobs, func(a, b *model.Job) int {
		return cmp.Or(b.CreatedAt.Compare(a.CreatedAt), cmp.Compare(b.ID, a.ID))
	})

	for _, job := range jobs {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		if job.Deleted || (after != nil && after.JobID != job.ID) {
			continue
		}
		sessions := slices.Concat(job.SessionIDs, job.GraphSessionIDs)
		seen := make(map[string]bool, len(sessions))
		for _, sid := range slices.Backward(sessions) {
			if sid == "" || seen[sid] || (after != nil && after.SessionID != sid) {
				continue
			}
			seen[sid] = true
			var offset, boundary int64
			var boundaryHash string
			for {
				if err := ctx.Err(); err != nil {
					return nil, nil, err
				}
				page, err := store.LoadPage(ctx, job.AgentID, job.ID, sid, offset, boundary, boundaryHash, searchPageSize)
				if err != nil {
					return nil, nil, fmt.Errorf("search session %s: %w", sid, err)
				}
				for index, msg := range slices.Backward(page.Messages) {
					if (msg.Role != chatmessage.User && msg.Role != chatmessage.Assistant) || msg.RoundUsage != nil {
						continue
					}
					messageID := msg.TranscriptID(sid, page.Offsets[index])
					if after != nil {
						if messageID == after.MessageID {
							after = nil
						}
						continue
					}
					content, _, _ := HistoryMessageContent(msg)
					before, match, rest := searchExcerpt(content, query)
					if match == "" {
						continue
					}
					if len(results) == searchResultLimit {
						last := results[len(results)-1]
						return results, &SearchPosition{JobID: last.JobID, SessionID: last.SessionID, MessageID: last.MessageID}, nil
					}
					results = append(results, model.SessionMessageMatch{
						JobID: job.ID, JobTitle: job.Title, AgentID: job.AgentID, AgentName: job.Agent.Name,
						SessionID: sid, MessageID: messageID, Role: model.MessageRole(msg.Role),
						StartedAt: HistoryInt64(msg.Extra[msgextra.KeyStartedAt]),
						Before:    before, Match: match, After: rest,
					})
				}
				if !page.HasMore {
					break
				}
				offset, boundary, boundaryHash = page.StartOffset, page.BoundaryEndOffset, page.BoundaryHash
			}
		}
	}
	if after != nil {
		return nil, nil, ErrSearchPositionChanged
	}
	return results, nil, nil
}

func searchExcerpt(content, lowerQuery string) (before, match, after string) {
	text := strings.Join(strings.Fields(content), " ")
	lowerText := strings.ToLower(text)
	index := strings.Index(lowerText, lowerQuery)
	if index < 0 {
		return "", "", ""
	}
	// Case conversion preserves rune counts, but can change byte lengths.
	start := utf8.RuneCountInString(lowerText[:index])
	end := start + utf8.RuneCountInString(lowerQuery)
	runes := []rune(text)
	left := max(0, start-48)
	right := min(len(runes), end+112)
	before = string(runes[left:start])
	after = string(runes[end:right])
	if left > 0 {
		before = "…" + before
	}
	if right < len(runes) {
		after += "…"
	}
	return before, string(runes[start:end]), after
}
