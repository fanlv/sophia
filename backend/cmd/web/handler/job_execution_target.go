package handler

import (
	"context"
	"fmt"
	"path"
	"path/filepath"

	"github.com/fanlv/sophia/backend/types/model"
)

type jobExecutionTarget struct {
	environmentID string
	workdir       string
	convention    model.ProjectConventionSnapshot
}

func initialJobTarget(j *model.Job) jobExecutionTarget {
	return jobExecutionTarget{model.ExecutionEnvironmentID(j.EnvironmentID), j.Workdir, j.ProjectConvention}
}

func (h *Handler) jobTarget(j *model.Job, sessionID string) jobExecutionTarget {
	target := initialJobTarget(j)
	if sessionID == "" && j.Mode == model.JobModeInteractive && len(j.SessionIDs) > 0 {
		sessionID = j.SessionIDs[len(j.SessionIDs)-1]
	}
	if sessionID != "" {
		if session, ok := h.lookupSession(sessionID); ok {
			target.environmentID = firstNonEmptyString(session.EnvironmentID, target.environmentID)
			target.workdir = firstNonEmptyString(session.Workdir, target.workdir)
			if session.ProjectConvention != nil {
				target.convention = *session.ProjectConvention
			}
		}
	}
	return target
}

func (h *Handler) activeJobEnvironment(j *model.Job) string {
	for _, message := range j.MessageQueue {
		if message.State == model.QueuedMessageStateProcessing {
			return model.QueuedMessageEnvironment(j, message)
		}
	}
	return h.jobTarget(j, "").environmentID
}

func (t jobExecutionTarget) sameLocation(other jobExecutionTarget) bool {
	return t.environmentID == other.environmentID && t.workdir == other.workdir
}

func (h *Handler) requestedJobTarget(j *model.Job, req *model.JobMessageRequest) (jobExecutionTarget, jobExecutionTarget, error) {
	sessionID := ""
	if j.Mode != model.JobModeInteractive {
		if req.EnvironmentID != "" || req.Workdir != "" {
			return jobExecutionTarget{}, jobExecutionTarget{}, fmt.Errorf("only interactive jobs can change their execution environment")
		}
		if j.HasSession(req.SessionID) {
			sessionID = req.SessionID
		}
	}
	current := h.jobTarget(j, sessionID)
	target := current
	if req.EnvironmentID != "" {
		target.environmentID = req.EnvironmentID
		if req.Workdir == "" && req.EnvironmentID == model.ExecutionEnvironmentID(j.EnvironmentID) && req.EnvironmentID != current.environmentID {
			target.workdir = j.Workdir
		}
		target.workdir = firstNonEmptyString(req.Workdir, target.workdir)
	} else if req.Workdir != "" {
		return current, target, fmt.Errorf("environmentId is required when selecting a working directory")
	}
	return current, target, nil
}

func (h *Handler) validateJobTargetChange(ctx context.Context, current, target jobExecutionTarget) error {
	if target.sameLocation(current) {
		return nil
	}
	isAbsolute := filepath.IsAbs
	if target.environmentID != model.LocalEnvironmentID {
		isAbsolute = path.IsAbs
	}
	if !isAbsolute(target.workdir) {
		return fmt.Errorf("environment %q requires an absolute working directory, received %q", target.environmentID, target.workdir)
	}
	if err := h.validateExecutionDirectory(ctx, target.environmentID, target.workdir); err != nil {
		return fmt.Errorf("working directory %q on environment %q: %w", target.workdir, target.environmentID, err)
	}
	return nil
}
