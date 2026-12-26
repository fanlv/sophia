package environments

import (
	"context"
	"io"

	"github.com/fanlv/sophia/backend/pkg/daemon"
)

type resumableCall struct {
	environmentID string
	stream        *daemon.ResumableStream
}

func (s *Service) OpenACP(ctx context.Context, id string, req daemon.Request) (io.ReadWriteCloser, error) {
	stream, err := s.Open(ctx, id, req, nil)
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	_, active := s.active[stream.Conn]
	if !active {
		s.mu.Unlock()
		_ = stream.Close()
		return nil, ErrInactive
	}
	delete(s.active, stream.Conn)
	relay := daemon.NewResumableStream(func() {
		s.mu.Lock()
		delete(s.resumable, stream.RequestID)
		s.mu.Unlock()
	})
	s.resumable[stream.RequestID] = resumableCall{environmentID: id, stream: relay}
	relay.Attach(stream.Conn)
	s.mu.Unlock()
	return relay, nil
}
