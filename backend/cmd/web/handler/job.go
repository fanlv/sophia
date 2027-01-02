package handler

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	fsmodel "github.com/fanlv/sophia/backend/pkg/fileserver/model"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/agent"
	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/services/environments"
	jobsvc "github.com/fanlv/sophia/backend/services/job"
	"github.com/fanlv/sophia/backend/types/model"
)

func (h *Handler) JobCreate(ctx context.Context, c *app.RequestContext) {
	var req model.CreateJobRequest
	if err := c.BindJSON(&req); err != nil {
		logger.Warnf(ctx, "[job] create: parse request failed: %v", err)
		httputil.BadRequest(c, err.Error())
		return
	}

	ctx = h.withEnvironmentPrincipal(ctx, c)
	principal, _ := CurrentPrincipal(c)
	if auth.IsChatOnly(principal) {
		if !chatAgentAllowed(principal, req.AgentID) {
			c.JSON(http.StatusForbidden, map[string]string{"error": "the Agent is not assigned to this chat account"})
			return
		}
		if req.EnvironmentID != "" || req.Workdir != "" || req.AIProviderType != "" || req.ModelID != "" || req.ACPMode != "" || req.ACPThoughtLevel != "" {
			httputil.BadRequest(c, "use the assigned Agent's execution settings")
			return
		}
		entry, err := h.agents.Get(req.AgentID)
		if err != nil {
			httputil.MapError(c, err, agentErrorMappings)
			return
		}
		ctx = withChatEnvironment(ctx, principal.User.ID, model.ExecutionEnvironmentID(entry.Directory.EnvironmentID))
	}
	job, duplicate, err := h.createJobIdempotent(ctx, &req)
	if err != nil {
		logger.Errorf(ctx, "[job] create failed: type=%s err=%v", req.AIProviderType, err)
		if errors.Is(err, jobsvc.ErrClientMessageIDConflict) || errors.Is(err, agent.ErrConflict) {
			httputil.Conflict(c, err.Error())
		} else if errors.Is(err, errEnvironmentForbidden) {
			c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: err.Error()})
		} else if errors.Is(err, environments.ErrOffline) || errors.Is(err, environments.ErrInactive) {
			httputil.MapError(c, err, environmentErrors)
		} else if errors.Is(err, errJobPersistFailed) {
			httputil.InternalError(c, err.Error())
		} else {
			httputil.BadRequest(c, err.Error())
		}
		return
	}

	logger.Debugf(ctx, "[job] created: jobId=%s type=%s", job.ID, req.AIProviderType)

	response := model.CreateJobResponse{
		JobID:         job.ID,
		EnvironmentID: model.ExecutionEnvironmentID(job.EnvironmentID),
		Workdir:       job.Workdir,
		CreatedAt:     job.CreatedAt.UnixMilli(),
		Status:        map[bool]string{false: "created", true: "duplicate"}[duplicate],
	}
	if auth.IsChatOnly(principal) {
		response.Workdir = ""
	}
	c.JSON(http.StatusOK, response)
}

func (h *Handler) createJobIdempotent(ctx context.Context, req *model.CreateJobRequest) (*model.Job, bool, error) {
	if req.Mode == "" {
		req.Mode = model.JobModeInteractive
	}
	owner, _ := ctx.Value(environmentPrincipalKey{}).(environmentPrincipal)
	if h.agents != nil && req.ClientMessageID != "" {
		if existing, ok := jobsvc.FindCreatedJob(h.jobService, owner.id, req.ClientMessageID); ok {
			if req.Workdir == "" {
				req.Workdir = existing.Workdir
			}
			hash, err := model.InteractiveJobCreationHash(req)
			if err != nil {
				return nil, false, err
			}
			if existing.CreationClientMessageID != req.ClientMessageID || existing.CreationPayloadHash != hash {
				return nil, false, fmt.Errorf("%w: %q", jobsvc.ErrClientMessageIDConflict, req.ClientMessageID)
			}
			return existing, true, nil
		}
	}

	job, err := h.buildJob(ctx, req)
	if err != nil {
		return nil, false, err
	}
	if req.ClientMessageID == "" {
		if err := h.persistCreatedJob(ctx, job, req); err != nil {
			return nil, false, err
		}
		return job, false, nil
	}
	job.CreationPayloadHash, err = model.InteractiveJobCreationHash(req)
	if err != nil {
		return nil, false, err
	}
	job.ID = jobsvc.OwnedJobID(job.OwnerID, req.ClientMessageID)
	job.CreationClientMessageID = req.ClientMessageID
	created, duplicate, err := h.jobService.CreateIdempotent(job)
	if err != nil {
		if errors.Is(err, jobsvc.ErrClientMessageIDConflict) {
			return nil, false, err
		}
		return nil, false, fmt.Errorf("%w: %v", errJobPersistFailed, err)
	}
	if !duplicate && owner.chatEnvironment == "" && job.EnvironmentID == model.LocalEnvironmentID && req.Workdir != "" && h.recentDirsService != nil {
		if err := h.recentDirsService.Add(ctx, req.Workdir); err != nil {
			logger.Warnf(ctx, "[job] save recent dir failed: dir=%s err=%v", req.Workdir, err)
		}
	}
	return created, duplicate, nil
}

// errJobPersistFailed wraps errors from persisting a newly created job so
// the HTTP handler can map them to 500 while validation errors map to 400.
var errJobPersistFailed = errors.New("failed to persist job")

func (h *Handler) buildJob(ctx context.Context, req *model.CreateJobRequest) (*model.Job, error) {
	if req.Mode == "" {
		req.Mode = model.JobModeInteractive
	}
	if req.Mode != model.JobModeInteractive {
		return nil, fmt.Errorf("mode must be interactive")
	}

	if req.AgentID == "" {
		return nil, fmt.Errorf("agentId is required")
	}
	var ws *model.AgentSummary
	var entry agent.Entry
	if h.agents != nil {
		var err error
		entry, err = h.agents.Get(req.AgentID)
		if err != nil {
			return nil, err
		}
		summary := entry.Summary()
		ws = &summary
	} else {
		var ok bool
		ws, ok = h.agentService.Find(req.AgentID)
		if !ok {
			return nil, fmt.Errorf("agent not found")
		}
	}

	agentEnvironmentID := model.ExecutionEnvironmentID(ws.EnvironmentID)
	environmentID := firstNonEmptyString(req.EnvironmentID, agentEnvironmentID)
	owner, _ := ctx.Value(environmentPrincipalKey{}).(environmentPrincipal)
	if owner.chatEnvironment != "" && (environmentID != owner.chatEnvironment || environmentID != agentEnvironmentID) {
		return nil, fmt.Errorf("%w: Agent %q execution binding changed", errEnvironmentForbidden, ws.Title)
	}
	if req.BindingVersion == nil && owner.chatEnvironment == "" && (agentEnvironmentID != model.LocalEnvironmentID || environmentID != agentEnvironmentID || entry.Directory.RequiresConfirmation) ||
		req.BindingVersion != nil && *req.BindingVersion != ws.BindingVersion {
		return nil, fmt.Errorf("%w: Agent %q execution target changed; reload and confirm the current binding", agent.ErrConflict, ws.Title)
	}
	if err := h.checkEnvironment(ctx, environmentID, environments.Execute); err != nil {
		return nil, err
	}
	boundDir := ws.Workdir
	usesTemplate := entry.Directory.WorkdirTemplate != "" && (environmentID == agentEnvironmentID || req.Workdir == "")
	if usesTemplate {
		var err error
		boundDir, err = h.agents.ResolveWorkdir(ctx, environmentID, entry.Directory)
		if err != nil {
			return nil, err
		}
	}
	if environmentID == agentEnvironmentID && req.Workdir != "" && req.Workdir != boundDir {
		return nil, fmt.Errorf("%w: Agent %q uses working directory %q; select the directory in Agent settings", agent.ErrConflict, ws.Title, boundDir)
	}
	req.Workdir = firstNonEmptyString(req.Workdir, boundDir)
	if req.Workdir == "" {
		return nil, fmt.Errorf("Agent %q has no working directory on environment %q", ws.Title, environmentID)
	}
	if !usesTemplate {
		if err := h.validateExecutionDirectory(ctx, environmentID, req.Workdir); err != nil {
			return nil, err
		}
	}
	provider, modelID, acpMode, thoughtLevel := req.AIProviderType, req.ModelID, req.ACPMode, req.ACPThoughtLevel
	if provider == "" {
		provider = ws.DefaultAIProvider
		if modelID == "" {
			modelID = ws.DefaultModel
		}
		if acpMode == "" {
			acpMode = ws.DefaultACPMode
		}
		if thoughtLevel == "" {
			thoughtLevel = ws.DefaultThoughtLevel
		}
	} else if provider == ws.DefaultAIProvider && acpMode == "" {
		acpMode = ws.DefaultACPMode
	}
	if provider == "" {
		return nil, fmt.Errorf("select an AI Provider or set a default for Agent %q", ws.Title)
	}

	job := model.NewJob(req.Workdir, req.AgentID)
	job.OwnerID = owner.id
	job.EnvironmentID = environmentID
	job.AgentBindingVersion = ws.BindingVersion
	job.GroupChat = req.GroupChat
	job.Mode = req.Mode
	job.InitialAIProviderID = provider
	job.FirstModelID = modelID
	job.InitialACPMode = acpMode
	job.InitialACPThoughtLevel = thoughtLevel
	if h.agents != nil {
		job.Agent = entry.Identity()
		job.AgentInstructionsAsset = entry.Config.InstructionsAsset
		if err := h.captureJobInstructions(job); err != nil {
			return nil, err
		}
	}

	return job, nil
}

func (h *Handler) captureJobInstructions(j *model.Job) error {
	if h.agents == nil {
		return nil
	}
	if j.Agent.ID == "" {
		entry, err := h.agents.Get(j.AgentID)
		if err != nil {
			return err
		}
		j.Agent = entry.Identity()
		j.AgentInstructionsAsset = entry.Config.InstructionsAsset
	}
	if _, err := h.agents.Instructions(j.AgentID, j.AgentInstructionsAsset); err != nil {
		return fmt.Errorf("load Agent %q AGENTS.md: %w", j.AgentID, err)
	}
	return nil
}

func (h *Handler) persistCreatedJob(ctx context.Context, job *model.Job, req *model.CreateJobRequest) error {
	if err := h.jobService.Create(job); err != nil {
		return fmt.Errorf("%w: %v", errJobPersistFailed, err)
	}
	owner, _ := ctx.Value(environmentPrincipalKey{}).(environmentPrincipal)
	if owner.chatEnvironment == "" && job.EnvironmentID == model.LocalEnvironmentID && req.Workdir != "" && h.recentDirsService != nil {
		if err := h.recentDirsService.Add(ctx, req.Workdir); err != nil {
			logger.Warnf(ctx, "[job] save recent dir failed: dir=%s err=%v", req.Workdir, err)
		}
	}
	return nil
}

func (h *Handler) JobList(ctx context.Context, c *app.RequestContext) {
	wsID := string(c.Query("agentId"))
	environmentID := c.Query("environmentId")
	cursor := string(c.Query("cursor"))
	const (
		defaultLimit = 50
		// maxLimit bounds how many jobs a single page can ask for so a
		// client can't force the handler to materialise half a million
		// summaries per request. 500 is well above any real UI page size.
		maxLimit = 500
	)
	limit := defaultLimit
	if s := string(c.Query("limit")); s != "" {
		if n, err := strconv.Atoi(s); err == nil && n > 0 {
			if n > maxLimit {
				n = maxLimit
			}
			limit = n
		}
	}
	excludeScheduled := string(c.Query("excludeScheduled")) == "true"
	includeActive := cursor == "" && c.Query("includeActive") == "true"
	scope := jobViewScope(c)

	// Build a weak ETag from the agent-scoped job-list version only.
	// Cursor and excludeScheduled keep different pages / filters from sharing
	// one. Daily usage stats are intentionally not folded in, so stats writes do
	// not cause high-frequency list cache invalidation.
	jobsVersion := h.jobService.AgentListVersion(wsID)
	principal, _ := CurrentPrincipal(c)
	canShare := h.authService.HasPermission(principal, auth.PermissionJobShare)
	etag := fmt.Sprintf(`W/"%x:%t:%t:%x:%x:%d:%s:%d:%t:%t"`, scope.OwnerID, scope.ChatOnly, canShare, wsID, environmentID, jobsVersion, cursor, limit, excludeScheduled, includeActive)
	c.Header("Cache-Control", "private, no-cache, must-revalidate")
	c.Header("ETag", etag)
	if ifNoneMatch := string(c.GetHeader("If-None-Match")); ifNoneMatch == etag {
		c.Status(http.StatusNotModified)
		return
	}

	summaries, nextCursor, hasMore, _, active := h.jobService.ListByEnvironmentPaged(wsID, environmentID, cursor, limit, excludeScheduled, includeActive, scope)
	if !canShare {
		for i := range summaries {
			summaries[i].ShareToken = ""
		}
		for i := range active {
			active[i].ShareToken = ""
		}
	}

	var dailyStats map[string]model.DailyStatsEntry
	if environmentID == "" && h.authService.HasPermission(principal, auth.PermissionStatsRead) {
		dailyStats = h.collectDailyStats(ctx, wsID, summaries)
	}

	result := model.ListJobsResponse{
		Jobs:       summaries,
		NextCursor: nextCursor,
		HasMore:    hasMore,
		Version:    jobsVersion,
		DailyStats: dailyStats,
	}
	if includeActive {
		result.ActiveJobs = &active
	}
	c.JSON(http.StatusOK, result)
}

// collectDailyStats builds the per-day totals for the page returned by
// JobList. We project the days the current page actually touches (via
// summary.UpdatedAt) so the response stays bounded by the page size, and
// look them up via the usage-stats reader.
//
// When wsID is empty (all-agents filter) the reader aggregates across
// every agent for those days so the day-group header still renders a
// useful number instead of staying blank.
//
// Returns nil when no usage-stats service is wired or when the page has
// nothing to report — the frontend treats nil / empty identically.
func (h *Handler) collectDailyStats(ctx context.Context, wsID string, summaries []model.JobSummary) map[string]model.DailyStatsEntry {
	if h.usageStats == nil || len(summaries) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(summaries))
	days := make([]time.Time, 0, len(summaries))
	for _, s := range summaries {
		if s.UpdatedAt <= 0 {
			continue
		}
		t := time.UnixMilli(s.UpdatedAt)
		key := t.Format("2006-01-02")
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		days = append(days, t)
	}
	if len(days) == 0 {
		return nil
	}
	raw, err := h.usageStats.GetDailyTotals(wsID, days)
	if err != nil {
		logger.Warnf(ctx, "[job] collect daily usage stats failed: %v", err)
		if len(raw) == 0 {
			return nil
		}
	}
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]model.DailyStatsEntry, len(raw))
	for k, v := range raw {
		out[k] = model.DailyStatsEntry{TotalMs: v.TotalMs, TurnCount: v.TurnCount}
	}
	return out
}

func (h *Handler) JobGet(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	// The snapshot's lastEventSeq is the SSE resume point — a moving target
	// the client must re-fetch on every reconnect / 410 fallback. Caching
	// this response (even briefly) would feed stale seqs to the SSE
	// subscribe path and produce phantom 410s the server didn't actually
	// emit on the current request.
	c.Header("Cache-Control", "no-store")

	job, lastSeq, ok := h.jobService.GetWithSnapshotSeq(jobID)
	if !ok {
		httputil.NotFound(c, "job not found")
		return
	}
	if _, isPublic := getPublicJob(c); isPublic {
		refs := h.collectJobAIProviderRefs(ctx, job)
		resp := model.PublicJobResponse{
			ID:                  job.ID,
			Title:               job.Title,
			Mode:                job.Mode,
			Status:              job.Status,
			StartedAt:           job.StartedAt,
			FinishedAt:          job.FinishedAt,
			TotalTurnDurationMs: job.TotalTurnDurationMs,
			GraphRunID:          job.GraphRunID,
			SessionIDs:          append([]string(nil), job.SessionIDs...),
			SessionTimeline:     append([]string(nil), job.SessionTimeline...),
			LastRunOutcome:      job.LastRunOutcome,
			LastEventSeq:        lastSeq,
			ServerTime:          time.Now().UnixMilli(),
			AIProviders:         h.resolvePublicAIProviders(ctx, refs, job.ID),
		}
		if job.Progress != nil && job.Progress.LastError != "" {
			resp.Progress = &model.PublicJobProgress{LastError: job.Progress.LastError}
		}
		if job.ShareShowAgentName {
			resp.ShareContext.AgentName = job.Agent.Name
			if resp.ShareContext.AgentName == "" && h.agents != nil {
				if entry, err := h.agents.Read(job.AgentID); err == nil {
					resp.ShareContext.AgentName = entry.Config.Name
				}
			}
		}
		c.JSON(http.StatusOK, resp)
		return
	}
	target := h.jobTarget(job, "")
	job.EnvironmentID, job.Workdir = target.environmentID, target.workdir
	principal, _ := CurrentPrincipal(c)
	if !h.authService.HasPermission(principal, auth.PermissionJobShare) {
		job.ShareToken = ""
	}
	if h.agents != nil {
		if entry, err := h.agents.Read(job.AgentID); err == nil {
			if job.Agent.ID == "" {
				job.Agent = entry.Identity()
			} else {
				job.Agent.Deleted = entry.Config.Deleted
			}
		}
	}

	// Marshal as a flat envelope so the existing client shape (model.Job
	// fields at the root) continues to work while the new lastEventSeq
	// piggybacks alongside it. The client uses lastEventSeq as the
	// initial Last-Event-ID for the SSE subscription so resume after
	// page refresh / reconnect lands at the right point in the buffer.
	envelope := jobGetEnvelope{
		Job:                     job,
		LastEventSeq:            lastSeq,
		ServerTime:              time.Now().UnixMilli(),
		CanRetryTitleGeneration: canRetryJobTitle(job) && h.authService.HasPermission(principal, auth.PermissionJobManage),
	}
	c.JSON(http.StatusOK, envelope)
}

// jobGetEnvelope wraps the job snapshot with the SSE resume sequence the
// client should hand back on its first / next subscribe. Embedding *Job
// keeps the JSON shape backwards-compatible (job fields stay at the
// root) while adding lastEventSeq alongside.
type jobGetEnvelope struct {
	*model.Job
	LastEventSeq            uint64 `json:"lastEventSeq"`
	ServerTime              int64  `json:"serverTime"`
	CanRetryTitleGeneration bool   `json:"canRetryTitleGeneration,omitempty"`
}

func (h *Handler) collectJobAIProviderRefs(ctx context.Context, job *model.Job) []string {
	if job == nil {
		return nil
	}
	var refs []string
	seen := make(map[string]bool)
	if job.InitialAIProviderID != "" {
		seen[job.InitialAIProviderID] = true
		refs = append(refs, job.InitialAIProviderID)
	}
	for _, sessionID := range jobAllSessionIDs(job) {
		session, ok := h.lookupSession(sessionID)
		if !ok {
			session, ok = h.reloadSessionByID(sessionID)
		}
		if !ok || session == nil {
			continue
		}
		ref := session.AIProviderID
		if ref == "" {
			ref = session.Type
		}
		if ref != "" && !seen[ref] {
			seen[ref] = true
			refs = append(refs, ref)
		}
	}
	if job.GraphRunID != "" {
		if status, err := h.graphService.GetRunStatus(ctx, job.GraphRunID); err == nil && status.Run != nil {
			addSnapshot := func(snapshot model.GraphAIProviderSnapshot) {
				ref := snapshot.AIProviderID
				if ref == "" {
					ref = snapshot.AIProviderType
				}
				if ref != "" && !seen[ref] {
					seen[ref] = true
					refs = append(refs, ref)
				}
			}
			for _, snapshot := range status.Run.BaseSnapshot.AIProviderSnapshots {
				addSnapshot(snapshot)
			}
			for _, version := range status.Run.Versions {
				for _, snapshot := range version.AIProviderSnapshots {
					addSnapshot(snapshot)
				}
			}
		}
	}
	return refs
}

func (h *Handler) JobDelete(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	job, ok := h.jobService.Get(jobID)
	if !ok {
		httputil.NotFound(c, "job not found")
		return
	}

	// Mark as deleted first to prevent concurrent SendMessage
	// from launching new runs while we are cleaning up. MarkDeleted
	// runs under the service's internal lock so a concurrent Save() can't
	// overwrite the flag with a stale snapshot.
	if err := h.jobService.MarkDeleted(jobID); err != nil {
		logger.Errorf(ctx, "[job] delete: mark deleted failed: jobId=%s err=%v", jobID, err)
		httputil.InternalError(c, err.Error())
		return
	}

	if err := h.deleteMarkedJob(ctx, job); err != nil {
		logger.Errorf(ctx, "[job] delete failed: jobId=%s err=%v", jobID, err)
		httputil.InternalError(c, err.Error())
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "status": "ok"})
}

// validateWorkdir checks whether the given workdir exists and is a directory.
func validateWorkdir(workdir string) error {
	if workdir == "" {
		return nil
	}
	sb := fileserver.GetFileManager()
	stat, err := sb.FileStat(&fsmodel.FileStatRequest{Path: workdir})
	if err != nil {
		return fmt.Errorf("failed to check workdir: %w", err)
	}
	if !stat.Exists {
		return fmt.Errorf("workdir does not exist: %s", workdir)
	}
	if !stat.IsDir {
		return fmt.Errorf("workdir is not a directory: %s", workdir)
	}
	return nil
}

// ensureWorkdirWithinAgent rejects requests whose Workdir falls outside
// the agent's own Workdir. Frontend DirPicker already clamps selection,
// but we re-verify server-side so stale/scripted requests cannot pin a Job
// to agent A while running it inside agent B's tree.
//
// An empty wsWorkdir means the agent has no boundary configured (legacy
// or partially-provisioned); we fall back to the existence check only.
//
// Symlinks are resolved on both sides before the containment check, otherwise
// a symlink placed inside the agent (by the AI Provider itself or a prior job)
// could point at a sibling tree and still pass a lexical Rel() comparison.
func ensureWorkdirWithinAgent(workdir, wsWorkdir string) error {
	if workdir == "" || wsWorkdir == "" {
		return nil
	}
	realWs, err := resolveForContainment(wsWorkdir)
	if err != nil {
		return fmt.Errorf("resolve agent dir %s: %w", wsWorkdir, err)
	}
	realWd, err := resolveForContainment(workdir)
	if err != nil {
		return fmt.Errorf("resolve workdir %s: %w", workdir, err)
	}
	if realWd == realWs {
		return nil
	}
	rel, err := filepath.Rel(realWs, realWd)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return fmt.Errorf("workdir %s is outside agent directory %s", workdir, wsWorkdir)
	}
	return nil
}

// resolveForContainment returns the canonical absolute path with symlinks
// resolved. validateWorkdir already guarantees the path exists; we only
// reach here after that check has passed for both paths.
func resolveForContainment(p string) (string, error) {
	sb := fileserver.GetFileManager()
	res, err := sb.FileEvalSymlinks(&fsmodel.FileEvalSymlinksRequest{Path: filepath.Clean(p)})
	if err != nil {
		return "", err
	}
	return filepath.Clean(res.ResolvedPath), nil
}

func (h *Handler) JobShare(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	var req model.ConfigureJobShareRequest
	if len(c.Request.Body()) > 0 {
		if err := c.BindJSON(&req); err != nil {
			httputil.BadRequest(c, "invalid request body")
			return
		}
	}
	showAgentName := false
	if existing, found := h.jobService.Get(jobID); found && existing != nil && existing.ShareToken != "" {
		showAgentName = existing.ShareShowAgentName
	}
	if req.ShowAgentName != nil {
		showAgentName = *req.ShowAgentName
	}

	// ConfigureShare reads the current token and — if empty — mints and
	// persists a new one under the job service's internal lock, so
	// concurrent requests can't each generate a different token and
	// overwrite each other's Save.
	token, err := h.jobService.ConfigureShare(jobID, showAgentName, func() (string, error) {
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			return "", err
		}
		return hex.EncodeToString(buf), nil
	})
	if err != nil {
		if errors.Is(err, jobsvc.ErrJobNotFound) {
			httputil.NotFound(c, "job not found")
			return
		}
		logger.Errorf(ctx, "[job] share: configure failed: jobId=%s err=%v", jobID, err)
		httputil.InternalError(c, "failed to save share settings")
		return
	}

	c.JSON(http.StatusOK, model.ConfigureJobShareResponse{
		ShareToken: token, ShowAgentName: showAgentName,
	})
}

func (h *Handler) JobUnshare(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	// ClearShareToken wipes the token atomically under the job service's
	// internal lock; a Get+Save pair would let a concurrent UpdateTitle/
	// Save overwrite our cleared token with a stale snapshot.
	if err := h.jobService.ClearShareToken(jobID); err != nil {
		if errors.Is(err, jobsvc.ErrJobNotFound) {
			httputil.NotFound(c, "job not found")
			return
		}
		logger.Errorf(ctx, "[job] unshare: clear token failed: jobId=%s err=%v", jobID, err)
		httputil.InternalError(c, "failed to remove share token")
		return
	}

	c.JSON(http.StatusOK, map[string]bool{"ok": true})
}

// jobTitleMaxLen bounds the manually-set title length. Same limit the
// frontend enforces; mirrored here so a hand-crafted request can't bypass
// the UI and persist a megabyte-long Title into Job meta.
const jobTitleMaxLen = 200

type updateJobTitleRequest struct {
	Title string `json:"title"`
}

type updateJobPinRequest struct {
	Pinned bool `json:"pinned"`
}

func (h *Handler) JobUpdateTitle(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	var req updateJobTitleRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request body")
		return
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		httputil.BadRequest(c, "title cannot be empty")
		return
	}
	if utf8.RuneCountInString(title) > jobTitleMaxLen {
		httputil.BadRequest(c, fmt.Sprintf("title too long (max %d characters)", jobTitleMaxLen))
		return
	}

	if err := h.jobService.SetManualTitle(jobID, title); err != nil {
		if errors.Is(err, jobsvc.ErrJobNotFound) || errors.Is(err, jobsvc.ErrJobDeleted) {
			httputil.NotFound(c, "job not found")
			return
		}
		logger.Errorf(ctx, "[job] update title failed: jobId=%s err=%v", jobID, err)
		httputil.InternalError(c, fmt.Sprintf("failed to update title: %v", err))
		return
	}

	h.notifyGraphJobTitleChanged(ctx, jobID)
	c.JSON(http.StatusOK, map[string]string{"title": title})
}

func (h *Handler) JobUpdatePin(ctx context.Context, c *app.RequestContext) {
	jobID := c.Param("jobId")
	if jobID == "" {
		httputil.BadRequest(c, "jobId is required")
		return
	}

	var req updateJobPinRequest
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request body")
		return
	}

	pinnedAt, err := h.jobService.UpdatePinned(jobID, req.Pinned)
	if err != nil {
		if errors.Is(err, jobsvc.ErrJobNotFound) {
			httputil.NotFound(c, "job not found")
			return
		}
		logger.Errorf(ctx, "[job] update pin failed: jobId=%s pinned=%v err=%v", jobID, req.Pinned, err)
		httputil.InternalError(c, fmt.Sprintf("failed to update pin: %v", err))
		return
	}
	updatedAt := int64(0)
	if j, ok := h.jobService.Get(jobID); ok {
		updatedAt = j.UpdatedAt.UnixMilli()
	}

	c.JSON(http.StatusOK, map[string]any{
		"pinned":    req.Pinned,
		"pinnedAt":  pinnedAt,
		"updatedAt": updatedAt,
	})
}
