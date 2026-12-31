package httputil

import (
	"errors"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"syscall"
	"time"
)

var reservedNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
}

func IsPublicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.Zone() == "" && ip.IsGlobalUnicast() && !ip.IsPrivate() &&
		!slices.ContainsFunc(reservedNetworks, func(prefix netip.Prefix) bool { return prefix.Contains(ip) })
}

// NewPublicTransport checks the actual IP at dial time. Requests use neither
// ambient proxies nor cookies and the caller controls redirect handling.
func NewPublicTransport() *http.Transport {
	dialer := net.Dialer{Timeout: 6 * time.Second, Control: func(_, addr string, _ syscall.RawConn) error {
		host, _, _ := net.SplitHostPort(addr)
		ip, err := netip.ParseAddr(host)
		if err != nil || !IsPublicIP(ip) {
			return errors.New("connection blocked: destination is not a public IP address")
		}
		return nil
	}}
	return &http.Transport{DialContext: dialer.DialContext, TLSHandshakeTimeout: 6 * time.Second}
}
