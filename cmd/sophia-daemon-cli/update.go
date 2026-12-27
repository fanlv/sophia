package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"golang.org/x/term"
)

const (
	daemonReleasePath         = "/fanlv/sophia/releases"
	daemonReleases            = "https://github.com" + daemonReleasePath
	daemonTagPrefix           = "sophia-daemon-v"
	maxDaemonAsset            = 128 << 20
	releaseMetadataTimeout    = 30 * time.Second
	daemonDownloadIdleTimeout = 30 * time.Second
	autoUpdateInterval        = 6 * time.Hour
	autoUpdateFailureRetry    = 15 * time.Minute
)

var errDaemonDownloadIdle = fmt.Errorf("no download progress for %s: %w", daemonDownloadIdleTimeout, context.DeadlineExceeded)

func update(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("update", flag.ContinueOnError)
	flags.Usage = func() {
		fmt.Fprintln(flags.Output(), localText(
			"Usage: sophia-daemon-cli update\nInstall the latest official release. A running daemon switches when its active tasks finish.",
			"用法：sophia-daemon-cli update\n安装最新官方版本。运行中的 daemon 会等当前任务结束后切换。"))
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("update takes no arguments")
	}
	if !updatesSupported() {
		return fmt.Errorf("daemon updates are unavailable for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	binary, err := executablePath()
	if err != nil {
		return err
	}
	progress := &updateProgress{
		output:   os.Stderr,
		terminal: term.IsTerminal(int(os.Stderr.Fd())),
		interval: time.Second,
	}
	if progress.terminal {
		progress.interval = 200 * time.Millisecond
	}
	client := updateHTTPClient()
	defer client.CloseIdleConnections()
	fmt.Println(localText("Checking for a Sophia daemon update…", "正在检查 Sophia daemon 更新…"))
	current, changed, err := installLatest(ctx, client, binary, progress)
	if err != nil {
		return err
	}
	if changed {
		fmt.Printf(localText("Installed %s. A running daemon switches to it when idle.\n",
			"已安装 %s，运行中的 daemon 会在空闲时切换。\n"), current)
	} else {
		fmt.Printf(localText("Installed version %s is up to date.\n", "已安装的版本 %s 无需更新。\n"), current)
	}
	return nil
}

type updateProgress struct {
	output     io.Writer
	terminal   bool
	interval   time.Duration
	lastReport time.Time
	downloaded int64
	total      int64
	reported   int64
}

func (p *updateProgress) stage(format string, args ...any) {
	if p != nil {
		fmt.Fprintf(p.output, format+"\n", args...)
	}
}

func (p *updateProgress) copyDownload(dst io.Writer, src io.Reader, total int64) (int64, error) {
	if p == nil {
		return io.Copy(dst, src)
	}
	p.total = total
	p.lastReport = time.Now()
	size, err := io.Copy(io.MultiWriter(dst, p), src)
	p.showDownload(true)
	return size, err
}

func (p *updateProgress) Write(data []byte) (int, error) {
	p.downloaded += int64(len(data))
	if now := time.Now(); now.Sub(p.lastReport) >= p.interval {
		p.showDownload(false)
		p.lastReport = now
	}
	return len(data), nil
}

func (p *updateProgress) showDownload(final bool) {
	if final && !p.terminal && p.downloaded == p.reported {
		return
	}
	var line string
	if p.total > 0 {
		const mib = 1 << 20
		line = fmt.Sprintf(localText("Downloaded %.1f / %.1f MiB (%d%%)", "已下载 %.1f / %.1f MiB（%d%%）"),
			float64(p.downloaded)/mib, float64(p.total)/mib, min(p.downloaded*100/p.total, 100))
	} else {
		line = fmt.Sprintf(localText("Downloaded %d bytes", "已下载 %d 字节"), p.downloaded)
	}
	if p.terminal {
		line = "\r" + line
	}
	if final || !p.terminal {
		line += "\n"
	}
	fmt.Fprint(p.output, line)
	p.reported = p.downloaded
}

func updatesSupported() bool {
	return (runtime.GOOS == "darwin" || runtime.GOOS == "linux") &&
		(runtime.GOARCH == "arm64" || runtime.GOARCH == "amd64")
}

func releaseVersion(tag string) ([3]uint64, bool) {
	var numbers [3]uint64
	value, ok := strings.CutPrefix(tag, daemonTagPrefix)
	if !ok {
		return numbers, false
	}
	parts := strings.Split(value, ".")
	if len(parts) != len(numbers) {
		return numbers, false
	}
	for index, part := range parts {
		n, err := strconv.ParseUint(part, 10, 64)
		if err != nil || strconv.FormatUint(n, 10) != part {
			return numbers, false
		}
		numbers[index] = n
	}
	return numbers, true
}

func newerRelease(current, latest string) bool {
	old, oldOK := releaseVersion(current)
	new, newOK := releaseVersion(latest)
	return oldOK && newOK && slices.Compare(old[:], new[:]) < 0
}

func checkForUpdates(ctx context.Context, binary string) {
	if !updatesSupported() {
		return
	}
	if _, ok := releaseVersion(version); !ok {
		return
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	client := updateHTTPClient()
	defer client.CloseIdleConnections()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		release, changed, err := installLatest(ctx, client, binary, nil)
		switch {
		case ctx.Err() != nil:
			return
		case errors.Is(err, errLocked):
			timer.Reset(time.Minute)
			continue
		case err != nil:
			logger.Warnf(ctx, "Sophia daemon update failed: %v", err)
			timer.Reset(autoUpdateFailureRetry)
			continue
		case changed:
			logger.Infof(ctx, "Installed Sophia daemon update %s; activation waits for active streams to finish", release)
		}
		timer.Reset(autoUpdateInterval)
	}
}

func updateHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 30 * time.Second
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			host := next.URL.Host
			if len(via) >= 6 || next.URL.Scheme != "https" || next.URL.User != nil ||
				(host != "github.com" && host != "api.github.com" &&
					host != "release-assets.githubusercontent.com" && host != "objects.githubusercontent.com") {
				return errors.New("invalid GitHub release redirect")
			}
			return nil
		},
	}
}

func releaseResponse(ctx context.Context, client *http.Client, address string, statuses ...int) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "sophia-daemon-cli")
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(statuses, response.StatusCode) {
		_ = response.Body.Close()
		return nil, fmt.Errorf("%s returned %s", address, response.Status)
	}
	return response, nil
}

func binaryVersion(ctx context.Context, binary string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := executil.CommandContext(ctx, binary, "version")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	output, err := cmd.Output()
	if err != nil {
		details := strings.TrimSpace(string(output) + "\n" + stderr.String())
		return "", fmt.Errorf("check version of %s: %w: %s", binary, err, details)
	}
	return strings.TrimSpace(string(output)), nil
}

func activateDaemonUpdate(ctx context.Context, binary string) error {
	lock, err := lockDirectory(filepath.Dir(binary))
	if err != nil {
		return err
	}
	defer lock.Close()
	installed, err := binaryVersion(ctx, binary)
	if err != nil || !newerRelease(version, installed) {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	logger.Infof(ctx, "Restarting Sophia daemon to upgrade from %s to %s", version, installed)
	if err := execDaemon(binary); err != nil {
		return fmt.Errorf("execute %s (%s): %w", binary, installed, err)
	}
	return nil
}

func installLatest(ctx context.Context, client *http.Client, binary string, progress *updateProgress) (string, bool, error) {
	lock, err := lockDirectory(filepath.Dir(binary))
	if err != nil {
		return "", false, err
	}
	defer lock.Close()

	current, err := binaryVersion(ctx, binary)
	if err != nil {
		return "", false, err
	}
	if _, ok := releaseVersion(current); !ok {
		return "", false, errors.New(localText("Automatic updates are available for official release builds. Install a release first.",
			"请先安装官方发行版，开发构建没有可比对的发行版本号。"))
	}
	release, err := latestRelease(ctx, client)
	if err != nil {
		return "", false, fmt.Errorf("check the latest Sophia daemon release: %w", err)
	}
	if !newerRelease(current, release) {
		return current, false, nil
	}
	if err := replaceBinary(ctx, client, binary, release, progress); err != nil {
		return "", false, err
	}
	return release, true, nil
}

func latestRelease(ctx context.Context, client *http.Client) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, releaseMetadataTimeout)
	defer cancel()
	metadata := *client
	metadata.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	response, err := releaseResponse(ctx, &metadata, daemonReleases+"/latest",
		http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther,
		http.StatusTemporaryRedirect, http.StatusPermanentRedirect)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	location, err := response.Location()
	if err != nil {
		return "", fmt.Errorf("read GitHub latest release redirect: %w", err)
	}
	tag, ok := strings.CutPrefix(location.Path, daemonReleasePath+"/tag/")
	if location.Scheme != "https" || location.Host != "github.com" || location.User != nil || !ok {
		return "", fmt.Errorf("unexpected GitHub latest release redirect to %q", location.Scheme+"://"+location.Host+location.EscapedPath())
	}
	if _, ok := releaseVersion(tag); !ok {
		return "", fmt.Errorf("GitHub latest release %q is not a stable Sophia daemon release", tag)
	}
	return tag, nil
}

func replaceBinary(ctx context.Context, client *http.Client, binary, release string, progress *updateProgress) error {
	base := daemonReleases + "/download/" + release + "/"
	asset := "sophia-daemon-cli-" + runtime.GOOS + "-" + runtime.GOARCH
	progress.stage(localText("Fetching the checksum for %s…", "正在获取 %s 的校验文件…"), release)
	expected, err := releaseChecksum(ctx, client, base+"sha256sums.txt", asset)
	if err != nil {
		return fmt.Errorf("read checksums for %s: %w", release, err)
	}
	info, err := os.Stat(binary)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(binary), ".sophia-daemon-update-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	progress.stage(localText("Downloading the Sophia daemon…", "正在下载 Sophia daemon…"))
	hash := sha256.New()
	size, err := downloadDaemonAsset(ctx, client, base+asset, io.MultiWriter(file, hash), progress)
	if err != nil {
		return fmt.Errorf("download %s (%d bytes received): %w", asset, size, err)
	}
	progress.stage(localText("Verifying the downloaded daemon…", "正在校验下载的 daemon…"))
	if size > maxDaemonAsset || !bytes.Equal(hash.Sum(nil), expected) {
		return fmt.Errorf("SHA-256 verification failed for %s", asset)
	}
	if err := errors.Join(file.Chmod(info.Mode().Perm()), file.Sync(), file.Close()); err != nil {
		return err
	}
	actual, err := binaryVersion(ctx, file.Name())
	if err != nil {
		return err
	}
	if actual != release {
		return fmt.Errorf("downloaded daemon reports %q, expected %q", actual, release)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	progress.stage(localText("Installing the Sophia daemon…", "正在安装 Sophia daemon…"))
	return os.Rename(file.Name(), binary)
}

func downloadDaemonAsset(ctx context.Context, client *http.Client, address string, dst io.Writer, progress *updateProgress) (int64, error) {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	response, err := releaseResponse(ctx, client, address, http.StatusOK)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()

	timer := time.AfterFunc(daemonDownloadIdleTimeout, func() { cancel(errDaemonDownloadIdle) })
	defer timer.Stop()
	body := daemonDownloadReader{Reader: response.Body, timer: timer}
	size, err := progress.copyDownload(dst, io.LimitReader(body, maxDaemonAsset+1), response.ContentLength)
	if cause := context.Cause(ctx); err != nil && cause != nil {
		err = cause
	}
	return size, err
}

type daemonDownloadReader struct {
	io.Reader
	timer *time.Timer
}

func (r daemonDownloadReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	// Once the timer expires, its callback cancels the request.
	if n > 0 && r.timer.Stop() {
		r.timer.Reset(daemonDownloadIdleTimeout)
	}
	return n, err
}

func releaseChecksum(ctx context.Context, client *http.Client, address, asset string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, releaseMetadataTimeout)
	defer cancel()
	response, err := releaseResponse(ctx, client, address, http.StatusOK)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	const maxManifestSize = 16 << 10
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxManifestSize+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxManifestSize {
		return nil, errors.New("daemon release checksum file is too large")
	}
	var expected []byte
	for line := range strings.SplitSeq(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || strings.TrimPrefix(fields[1], "*") != asset {
			continue
		}
		digest, err := hex.DecodeString(fields[0])
		if err != nil || len(digest) != sha256.Size || expected != nil {
			return nil, fmt.Errorf("invalid SHA-256 entry for %s", asset)
		}
		expected = digest
	}
	if expected == nil {
		return nil, fmt.Errorf("no SHA-256 checksum published for %s", asset)
	}
	return expected, nil
}
