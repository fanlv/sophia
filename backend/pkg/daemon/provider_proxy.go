package daemon

import (
	"encoding/json"
	"errors"
	"fmt"

	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/gorilla/websocket"
)

func (r Runner) manageProxy(req Request, conn *websocket.Conn) error {
	if r.providersState == nil || r.providersState.proxy == nil {
		return WriteReply(conn, nil, fmt.Errorf("managed proxy is unavailable"))
	}
	proxy := r.providersState.proxy
	var err error
	switch req.Query {
	case "status":
	case "start":
		var action aiproviderproxy.Action
		if err := json.Unmarshal(req.Data, &action); err != nil {
			return WriteReply(conn, nil, fmt.Errorf("invalid proxy operation request body"))
		}
		err = proxy.Start(action)
	case "delete":
		err = proxy.Delete(req.Path)
	default:
		err = fmt.Errorf("unknown managed proxy operation %q", req.Query)
	}
	if errors.Is(err, aiproviderproxy.ErrBusy) {
		err = fmt.Errorf("%w: %v", ErrFileConflict, err)
	}
	return WriteReply(conn, proxy.Status(), err)
}
