package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
)

const (
	daemonReleaseAPI = "https://api.github.com/repos/fanlv/sophia/releases/latest"
	daemonReleases   = "https://github.com/fanlv/sophia/releases/download/"
	daemonTagPrefix  = "sophia-daemon-v"
	maxDaemonAsset   = 128 << 20
)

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
	fmt.Println(localText("Checking for a Sophia daemon update…", "正在检查 Sophia daemon 更新…"))
	current, changed, err := installLatest(ctx, updateHTTPClient(), binary)
	if err != nil {
		return err
	}
	if changed {
		fmt.Printf(localText("Installed %s. A running daemon switches to it when idle.\n",
			"已安装 %s，运行中的 daemon 会在空闲时切换。\n"), current)
	} else {
		fmt.Printf(localText("Version %s is up to date.\n", "当前版本 %s 无需更新。\n"), current)
	}
	return nil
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
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	client := updateHTTPClient()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		release, changed, err := installLatest(ctx, client, binary)
		switch {
		case ctx.Err() != nil:
			return
		case errors.Is(err, errLocked):
			timer.Reset(time.Minute)
			continue
		case err != nil:
			logger.Warnf(ctx, "Sophia daemon update failed: %v", err)
			timer.Reset(15 * time.Minute)
			continue
		case changed:
			logger.Infof(ctx, "Installed Sophia daemon update %s; activation waits for active streams to finish", release)
		}
		timer.Reset(6 * time.Hour)
	}
}

func updateHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 2 * time.Minute,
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

func releaseResponse(ctx context.Context, client *http.Client, address string) (io.ReadCloser, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "sophia-daemon-cli")
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		_ = response.Body.Close()
		return nil, fmt.Errorf("%s returned %s", address, response.Status)
	}
	return response.Body, nil
}

func binaryVersion(ctx context.Context, binary string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	output, err := executil.CommandContext(ctx, binary, "version").CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("check version of %s: %w: %s", binary, err, strings.TrimSpace(string(output)))
	}
	return strings.TrimSpace(string(output)), nil
}

func installLatest(ctx context.Context, client *http.Client, binary string) (string, bool, error) {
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
		return "", false, err
	}
	if !newerRelease(current, release) {
		return current, false, nil
	}
	if err := replaceBinary(ctx, client, binary, release); err != nil {
		return "", false, err
	}
	return release, true, nil
}

func latestRelease(ctx context.Context, client *http.Client) (string, error) {
	body, err := releaseResponse(ctx, client, daemonReleaseAPI)
	if err != nil {
		return "", err
	}
	defer body.Close()
	var release struct {
		Tag        string `json:"tag_name"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
	}
	if err := json.NewDecoder(io.LimitReader(body, 256<<10)).Decode(&release); err != nil {
		return "", fmt.Errorf("read the latest daemon release: %w", err)
	}
	if _, ok := releaseVersion(release.Tag); !ok || release.Draft || release.Prerelease {
		return "", fmt.Errorf("GitHub latest release %q is not a stable Sophia daemon release", release.Tag)
	}
	return release.Tag, nil
}

func replaceBinary(ctx context.Context, client *http.Client, binary, release string) error {
	base := daemonReleases + release + "/"
	asset := "sophia-daemon-cli-" + runtime.GOOS + "-" + runtime.GOARCH
	expected, err := releaseChecksum(ctx, client, base+"sha256sums.txt", asset)
	if err != nil {
		return err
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
	body, err := releaseResponse(ctx, client, base+asset)
	if err != nil {
		return err
	}
	defer body.Close()
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(body, maxDaemonAsset+1))
	if err != nil {
		return err
	}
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
	return os.Rename(file.Name(), binary)
}

func releaseChecksum(ctx context.Context, client *http.Client, address, asset string) ([]byte, error) {
	body, err := releaseResponse(ctx, client, address)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	const maxManifestSize = 16 << 10
	raw, err := io.ReadAll(io.LimitReader(body, maxManifestSize+1))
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
