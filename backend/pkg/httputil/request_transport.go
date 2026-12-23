package httputil

import (
	"context"
	"net"
	"strings"

	"github.com/cloudwego/hertz/pkg/app"
)

const requestHTTPSKey = "requestHTTPS"

// RequestTransport records HTTPS using either the server's TLS listener or the
// scheme supplied by the immediate trusted proxy.
func RequestTransport(directTLS bool, trustedProxies []*net.IPNet) app.HandlerFunc {
	return func(ctx context.Context, c *app.RequestContext) {
		if directTLS || (strings.EqualFold(strings.TrimSpace(string(c.GetHeader("X-Forwarded-Proto"))), "https") &&
			isTrustedProxy(c.RemoteAddr(), trustedProxies)) {
			c.Set(requestHTTPSKey, true)
		}
		c.Next(ctx)
	}
}

func RequestIsHTTPS(c *app.RequestContext) bool {
	return c.GetBool(requestHTTPSKey)
}

// RequestAllowsTOTP also permits local CLI and development connections.
func RequestAllowsTOTP(c *app.RequestContext) bool {
	if RequestIsHTTPS(c) {
		return true
	}
	remote := c.RemoteAddr()
	if remote == nil {
		return false
	}
	clientHost, _, err := net.SplitHostPort(remote.String())
	if err != nil || !net.ParseIP(clientHost).IsLoopback() || !net.ParseIP(c.ClientIP()).IsLoopback() {
		return false
	}
	host := string(c.Host())
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	return strings.EqualFold(host, "localhost") || net.ParseIP(strings.Trim(host, "[]")).IsLoopback()
}

func isTrustedProxy(remote net.Addr, trustedProxies []*net.IPNet) bool {
	host, _, err := net.SplitHostPort(remote.String())
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	for _, proxy := range trustedProxies {
		if proxy.Contains(ip) {
			return true
		}
	}
	return false
}
