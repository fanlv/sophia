package daemon

import (
	"context"
	"time"

	"github.com/fanlv/sophia/backend/pkg/fileserver"
	"github.com/gorilla/websocket"
)

func (r *Runner) readerSearch(ctx context.Context, req Request, conn *websocket.Conn) error {
	req.Scope = req.Path
	w, err := r.requestWorkspace(req)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer w.root.Close()

	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	go func() {
		// The server closes the stream when it no longer needs the result.
		_, _, _ = conn.NextReader()
		cancel()
	}()
	result, err := fileserver.SearchRoot(ctx, w.root, w.base, fileserver.SearchOptions{
		Query: req.Query, ShowHidden: req.ShowHidden,
	}, w.hidden)
	return WriteReply(conn, result, err)
}
