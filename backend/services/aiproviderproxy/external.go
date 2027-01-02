package aiproviderproxy

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func parseExternalProxy(input string) (*url.URL, error) {
	proxy, err := url.Parse(strings.TrimSpace(input))
	if err != nil || proxy.Hostname() == "" || (proxy.Scheme != "http" && proxy.Scheme != "https") {
		return nil, errors.New("enter a valid HTTP or HTTPS proxy URL, for example http://127.0.0.1:7897")
	}
	if proxy.User != nil || (proxy.Path != "" && proxy.Path != "/") || proxy.ForceQuery || proxy.RawQuery != "" || proxy.Fragment != "" {
		return nil, errors.New("the proxy URL must contain only a scheme, host, and optional port")
	}
	port := proxy.Port()
	if port == "" && !strings.HasSuffix(proxy.Host, ":") {
		port = "80"
		if proxy.Scheme == "https" {
			port = "443"
		}
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil || number == 0 {
		return nil, errors.New("the proxy port must be between 1 and 65535")
	}
	return &url.URL{Scheme: proxy.Scheme, Host: net.JoinHostPort(proxy.Hostname(), strconv.FormatUint(number, 10))}, nil
}

func dialExternalProxy(ctx context.Context, proxy *url.URL, relayPort int) (net.Conn, error) {
	port := strconv.Itoa(relayPort)
	dialer := &net.Dialer{Timeout: 3 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		// Control sees the resolved IP, including when the URL uses a hostname.
		host, targetPort, err := net.SplitHostPort(address)
		if err == nil && targetPort == port && net.ParseIP(host).Equal(net.IPv4(127, 0, 0, 1)) {
			return errors.New("the proxy address points to Sophia's own proxy listener")
		}
		return nil
	}}
	if proxy.Scheme == "https" {
		return (&tls.Dialer{NetDialer: dialer}).DialContext(ctx, "tcp", proxy.Host)
	}
	return dialer.DialContext(ctx, "tcp", proxy.Host)
}

func (s *Service) setExternalProxy(ctx context.Context, rawURL string) error {
	proxy, err := parseExternalProxy(rawURL)
	if err != nil {
		return err
	}
	s.mu.Lock()
	alreadyListening := s.listener != nil
	port, err := s.listenLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	conn, err := dialExternalProxy(ctx, proxy, port)
	if err != nil {
		err = fmt.Errorf("connect to the existing proxy: %w", err)
	} else {
		_ = conn.Close()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		err = ctx.Err()
	}
	if err == nil {
		next := s.state
		next.Port, next.Enabled = port, false
		next.ExternalAddress, next.ExternalEnabled = proxy.String(), true
		err = s.saveLocked(next)
	}
	if err != nil {
		if !alreadyListening && s.listener != nil {
			_ = s.listener.Close()
			s.listener = nil
		}
		return err
	}
	s.externalProxy = proxy
	s.swapLocked(nil)
	return nil
}

func (s *Service) stopExternalProxy() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.state.ExternalEnabled {
		return nil
	}
	next := s.state
	next.ExternalEnabled = false
	if err := s.saveLocked(next); err != nil {
		return err
	}
	s.externalProxy = nil
	s.runtimeError = ""
	return nil
}
