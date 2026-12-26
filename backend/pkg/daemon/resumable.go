package daemon

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	resumeGrace    = 90 * time.Second
	relayChunkSize = 64 << 10
	relayData      = byte(1)
	relayAck       = byte(2)
	relayHeader    = 9
)

// ResumableStream is the lifetime of one ACP subprocess. WebSocket connections
// can be replaced without the ACP caller or provider observing duplicate bytes.
// At most one frame in each direction can be awaiting acknowledgment.
type ResumableStream struct {
	mu       sync.Mutex
	conn     *websocket.Conn
	changed  chan struct{}
	done     chan struct{}
	expire   *time.Timer
	err      error
	received uint64
	acked    uint64
	next     uint64

	sending sync.Mutex
	writing sync.Mutex
	inbound chan []byte
	unread  []byte

	onClose func()
}

func NewResumableStream(onClose func()) *ResumableStream {
	return &ResumableStream{
		changed: make(chan struct{}), done: make(chan struct{}),
		inbound: make(chan []byte, 8), onClose: onClose,
	}
}

func (r *ResumableStream) Attach(conn *websocket.Conn) bool {
	r.mu.Lock()
	if r.err != nil {
		r.mu.Unlock()
		return false
	}
	previous := r.conn
	r.conn = conn
	if r.expire != nil {
		r.expire.Stop()
		r.expire = nil
	}
	r.signal()
	r.mu.Unlock()

	if previous != nil {
		_ = previous.Close()
	}
	conn.SetReadLimit(relayChunkSize + relayHeader)
	_ = conn.SetReadDeadline(time.Now().Add(3 * Heartbeat))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(3 * Heartbeat)) })
	socketDone := make(chan struct{})
	go r.receive(conn, socketDone)
	go r.heartbeat(conn, socketDone)
	return true
}

func (r *ResumableStream) Done() <-chan struct{} { return r.done }

// WaitDisconnected waits for the socket currently relaying data to be lost.
func (r *ResumableStream) WaitDisconnected(ctx context.Context) error {
	for {
		r.mu.Lock()
		changed, conn, err := r.changed, r.conn, r.err
		r.mu.Unlock()
		if err != nil {
			return err
		}
		if conn == nil {
			return nil
		}
		select {
		case <-changed:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (r *ResumableStream) Close() error {
	r.finish(io.EOF)
	return nil
}

func (r *ResumableStream) finish(err error) {
	r.finishOnSocket(err, nil, false)
}

func (r *ResumableStream) finishOnSocket(err error, expected *websocket.Conn, checkSocket bool) {
	r.mu.Lock()
	if r.err != nil || checkSocket && r.conn != expected {
		r.mu.Unlock()
		return
	}
	r.err = err
	if r.expire != nil {
		r.expire.Stop()
		r.expire = nil
	}
	conn := r.conn
	r.conn = nil
	close(r.done)
	r.signal()
	r.mu.Unlock()

	if conn != nil {
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""),
			time.Now().Add(time.Second))
		_ = conn.Close()
	}
	if r.onClose != nil {
		r.onClose()
	}
}

func (r *ResumableStream) signal() {
	close(r.changed)
	r.changed = make(chan struct{})
}

func (r *ResumableStream) lost(conn *websocket.Conn) {
	_ = conn.Close()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.conn != conn || r.err != nil {
		return
	}
	r.conn = nil
	r.expire = time.AfterFunc(resumeGrace, func() {
		r.finishOnSocket(errors.New("daemon stream did not reconnect within 90 seconds"), nil, true)
	})
	r.signal()
}

func (r *ResumableStream) heartbeat(conn *websocket.Conn, done <-chan struct{}) {
	ticker := time.NewTicker(Heartbeat)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(WriteTimeout))
			if err != nil {
				r.lost(conn)
				return
			}
		}
	}
}

func (r *ResumableStream) receive(conn *websocket.Conn, done chan<- struct{}) {
	defer close(done)
	defer r.lost(conn)
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil {
			if websocket.IsCloseError(err, websocket.CloseNormalClosure) {
				r.finishOnSocket(io.EOF, conn, true)
			}
			return
		}
		if kind != websocket.BinaryMessage || len(data) < relayHeader {
			return
		}
		number := binary.BigEndian.Uint64(data[1:relayHeader])
		r.mu.Lock()
		if r.conn != conn || r.err != nil {
			r.mu.Unlock()
			return
		}
		switch data[0] {
		case relayAck:
			if number > r.next {
				r.mu.Unlock()
				return
			}
			if number > r.acked {
				r.acked = number
				r.signal()
			}
			r.mu.Unlock()
		case relayData:
			if number > r.received+1 || len(data) == relayHeader {
				r.mu.Unlock()
				return
			}
			if number > r.received {
				select {
				case r.inbound <- data[relayHeader:]:
					r.received = number
				default:
					// The sender retries this frame when the receiver can
					// accept it. The acknowledgment only covers accepted data.
				}
			}
			received := r.received
			r.mu.Unlock()
			ack := make([]byte, relayHeader)
			ack[0] = relayAck
			binary.BigEndian.PutUint64(ack[1:], received)
			if err := r.writeFrame(conn, ack); err != nil {
				return
			}
		default:
			r.mu.Unlock()
			return
		}
	}
}

func (r *ResumableStream) writeFrame(conn *websocket.Conn, frame []byte) error {
	r.writing.Lock()
	defer r.writing.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(WriteTimeout))
	return conn.WriteMessage(websocket.BinaryMessage, frame)
}

func (r *ResumableStream) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if len(r.unread) == 0 {
		select {
		case r.unread = <-r.inbound:
		default:
			select {
			case r.unread = <-r.inbound:
			case <-r.done:
				// Retain final output already accepted before socket close.
				select {
				case r.unread = <-r.inbound:
				default:
					r.mu.Lock()
					defer r.mu.Unlock()
					return 0, r.err
				}
			}
		}
	}
	count := copy(p, r.unread)
	r.unread = r.unread[count:]
	return count, nil
}

func (r *ResumableStream) Write(p []byte) (int, error) {
	r.sending.Lock()
	defer r.sending.Unlock()
	written := 0
	for len(p) > 0 {
		size := min(relayChunkSize, len(p))
		if err := r.send(p[:size]); err != nil {
			return written, err
		}
		p, written = p[size:], written+size
	}
	return written, nil
}

func (r *ResumableStream) send(data []byte) error {
	r.mu.Lock()
	r.next++
	number := r.next
	r.mu.Unlock()
	payload := make([]byte, relayHeader+len(data))
	payload[0] = relayData
	binary.BigEndian.PutUint64(payload[1:], number)
	copy(payload[relayHeader:], data)
	for {
		r.mu.Lock()
		changed, conn, err, acked := r.changed, r.conn, r.err, r.acked
		r.mu.Unlock()
		if acked >= number {
			return nil
		}
		if err != nil {
			return fmt.Errorf("write daemon stream: %w", err)
		}
		if conn == nil {
			<-changed
			continue
		}
		if err := r.writeFrame(conn, payload); err != nil {
			r.lost(conn)
			continue
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-timer.C:
		case <-changed:
			timer.Stop()
		}
	}
}
