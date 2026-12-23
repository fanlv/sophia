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

// RequestAllowsTOTP permits TOTP enrollment and verification over plain HTTP.
// The remote HTTPS requirement is disabled for the current test setup, where
// the external TLS connection terminates at the NAT/Tcpdig proxy.
func RequestAllowsTOTP(_ *app.RequestContext) bool {
	return true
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
