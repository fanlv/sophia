package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/gorilla/websocket"
)

// The E2E backend listens on HTTP. This loopback proxy supplies TLS to the
// real daemon client, which trusts only the test server's certificate.
func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: reader-daemon BACKEND_URL STATE_DIR")
	}
	backend, err := url.Parse(os.Args[1])
	if err != nil || backend.Scheme != "http" || backend.Hostname() != "127.0.0.1" {
		log.Fatal("expected the isolated loopback backend URL")
	}
	code, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
	if err != nil {
		log.Fatal(err)
	}
	tlsServer := httptest.NewTLSServer(httputil.NewSingleHostReverseProxy(backend))
	defer tlsServer.Close()
	client := daemon.Client{
		HTTP:      tlsServer.Client(),
		WebSocket: &websocket.Dialer{TLSClientConfig: tlsServer.Client().Transport.(*http.Transport).TLSClientConfig},
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	cfg := daemon.ClientConfig{Server: tlsServer.URL}
	host := daemon.HostInfo("reader-e2e")
	if err := client.Pair(ctx, &cfg, strings.TrimSpace(string(code)), host); err != nil {
		log.Fatal(err)
	}
	fmt.Println(cfg.EnvironmentID)
	if err := client.Run(ctx, cfg, daemon.Runner{StateDir: os.Args[2]}, host); err != nil {
		log.Fatal(err)
	}
}
