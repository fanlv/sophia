package versioncheck

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/httputil"
)

// Older manus-acp builds cannot check for updates. Read the first release
// redirect, falling back to the metadata API without contacting the asset CDN.
func inspectGitHubRelease(ctx context.Context, repo string, proxy httputil.AIProviderProxyConfig) (string, error) {
	client := proxy.Client()
	defer client.CloseIdleConnections()
	client.Timeout = 4 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	version, err := latestTag(ctx, client, http.MethodHead, "https://github.com/"+repo+"/releases")
	if err == nil || ctx.Err() != nil {
		return version, err
	}
	version, fallbackErr := latestTag(ctx, client, http.MethodGet, "https://api.github.com/repos/"+repo+"/releases")
	if fallbackErr != nil {
		return "", fmt.Errorf("check latest GitHub release: %w", errors.Join(err, fallbackErr))
	}
	return version, nil
}

func latestTag(ctx context.Context, client *http.Client, method, releases string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, method, releases+"/latest", nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var tag string
	if method == http.MethodHead {
		location, err := resp.Location()
		if resp.StatusCode < 300 || resp.StatusCode >= 400 || err != nil {
			return "", fmt.Errorf("expected a release redirect from %s, got HTTP %d", req.URL, resp.StatusCode)
		}
		tag, _ = strings.CutPrefix(location.String(), releases+"/tag/")
	} else {
		if resp.StatusCode != http.StatusOK {
			return "", fmt.Errorf("%s returned HTTP %d", req.URL, resp.StatusCode)
		}
		var release struct {
			Tag        string `json:"tag_name"`
			Draft      bool   `json:"draft"`
			Prerelease bool   `json:"prerelease"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
			return "", fmt.Errorf("decode %s: %w", req.URL, err)
		}
		if !release.Draft && !release.Prerelease {
			tag = release.Tag
		}
	}
	version, ok := strings.CutPrefix(tag, "v")
	if !ok || !stableVersionPattern.MatchString(version) {
		return "", fmt.Errorf("invalid stable release from %s", req.URL)
	}
	return version, nil
}
