package acp

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	pkgacp "github.com/fanlv/sophia/backend/pkg/acp"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	typepath "github.com/fanlv/sophia/backend/types/path"
)

const maxArtifactBytes int64 = 64 << 20

// The provider's URL may be signed. Prefer a durable, job-authorized file
// link and keep signed query strings out of diagnostics.
func outputLinks(ctx context.Context, provider, jobID, sessionID string, links []pkgacp.ResourceLink) string {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	transport := httputil.NewPublicTransport()
	defer transport.CloseIdleConnections()
	var out strings.Builder
	seen := make(map[string]bool)
	remaining := 4 * maxArtifactBytes
	for _, link := range links {
		u, err := url.Parse(link.URI)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || seen[link.URI] {
			continue
		}
		seen[link.URI] = true
		name := artifactName(link.Name)
		target := u.String()
		note := ""
		if provider == "manus" {
			path, err := saveArtifact(ctx, transport, jobID, sessionID, name, u, &remaining)
			if err != nil {
				note = " (Manus temporary link, " + err.Error() + ")"
			} else {
				target = filepath.ToSlash(path)
			}
		}
		label := strings.NewReplacer("[", "\\[", "]", "\\]", "*", "\\*", "`", "\\`").Replace(name)
		target = strings.NewReplacer("(", "%28", ")", "%29", " ", "%20", "<", "%3C", ">", "%3E").Replace(target)
		fmt.Fprintf(&out, "\n\n[%s](%s)%s", label, target, note)
	}
	return out.String()
}

func artifactName(raw string) string {
	name := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune("/\\:*?\"<>|#%", r) {
			return '_'
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." || len(name) > 220 {
		return "attachment"
	}
	return name
}

func saveArtifact(ctx context.Context, transport http.RoundTripper, jobID, sessionID, name string, u *url.URL, remaining *int64) (string, error) {
	if !filepath.IsLocal(jobID) || filepath.Base(jobID) != jobID || jobID == "." || !filepath.IsLocal(sessionID) || filepath.Base(sessionID) != sessionID || sessionID == "." {
		return "", fmt.Errorf("missing local session")
	}
	if u.Port() != "" && u.Port() != "443" || ctx.Err() != nil || *remaining <= 0 {
		return "", fmt.Errorf("local copy skipped")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", fmt.Errorf("invalid download URL")
	}
	// RoundTrip does not follow redirects. Never include the Manus API key.
	res, err := transport.RoundTrip(req)
	if err != nil {
		return "", fmt.Errorf("download failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download returned HTTP %d", res.StatusCode)
	}
	limit := min(*remaining, maxArtifactBytes)
	if res.ContentLength > limit {
		return "", fmt.Errorf("attachment exceeds local copy limit")
	}
	root := filepath.Join(typepath.LocalSessionDir(jobID, sessionID), "attachments")
	if err := os.MkdirAll(root, 0700); err != nil {
		return "", fmt.Errorf("cannot create attachment directory")
	}
	dir, err := os.MkdirTemp(root, "file-")
	if err != nil {
		return "", fmt.Errorf("cannot create attachment directory")
	}
	path := filepath.Join(dir, name)
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(path)
			_ = os.Remove(dir)
		}
	}()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return "", fmt.Errorf("cannot create attachment")
	}
	n, copyErr := io.Copy(f, io.LimitReader(res.Body, limit+1))
	closeErr := f.Close()
	*remaining -= n
	if n > limit {
		return "", fmt.Errorf("attachment exceeds local copy limit")
	}
	if copyErr != nil || closeErr != nil || res.ContentLength >= 0 && n != res.ContentLength {
		return "", fmt.Errorf("incomplete local copy")
	}
	ok = true
	return path, nil
}
