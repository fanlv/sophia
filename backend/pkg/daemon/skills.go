package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/fanlv/sophia/backend/services/skills"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

type SkillsRequest struct {
	Action string                `json:"action"`
	Global bool                  `json:"global"`
	Add    model.SkillAddRequest `json:"add,omitempty"`
	Name   string                `json:"name,omitempty"`
}

func (r Runner) serveSkills(ctx context.Context, req Request, conn *websocket.Conn) error {
	if r.skills == nil {
		return WriteReply(conn, nil, fmt.Errorf("daemon Skills service is unavailable"))
	}
	var request SkillsRequest
	if err := json.Unmarshal(req.Data, &request); err != nil {
		return WriteReply(conn, nil, err)
	}
	scope := skills.Scope{Global: request.Global}
	if !request.Global {
		dir, err := r.executionDirectory(req)
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		scope.Dir = dir
	}
	if request.Action == "list" {
		items, ready, reason := r.skills.List(scope)
		return WriteReply(conn, model.SkillListResponse{Skills: items, Ready: ready, Error: reason}, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Minute)
	defer cancel()
	if err := startCommand(conn, cancel); err != nil {
		return err
	}
	var result model.SkillCommandResponse
	var err error
	switch request.Action {
	case "add":
		result.Output, err = r.skills.Add(ctx, request.Add, scope)
	case "remove":
		result.Output, err = r.skills.Remove(ctx, request.Name, scope)
	case "update":
		result.Output, err = r.skills.Update(ctx, scope)
	default:
		return WriteReply(conn, nil, fmt.Errorf("unknown Skills operation %q", request.Action))
	}
	if err != nil {
		result.Code, result.Msg = -1, err.Error()
	}
	return WriteReply(conn, result, nil)
}
