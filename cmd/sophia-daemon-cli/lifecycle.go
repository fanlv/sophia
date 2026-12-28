package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
)

const (
	runLockFile           = "daemon.lock"
	stopFile              = "daemon.stop"
	daemonActivationRetry = time.Minute
)

var errLocked = errors.New("another Sophia daemon operation holds the lock")

func takeLock(file *os.File, err error) (*os.File, error) {
	if err != nil {
		return nil, err
	}
	if err := platformLock(file); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("lock %s: %w", file.Name(), err)
	}
	return file, nil
}

func lockDirectory(dir string) (*os.File, error) {
	return takeLock(os.Open(dir))
}

func lockStateFile(state, name string) (*os.File, error) {
	return takeLock(os.OpenFile(filepath.Join(state, name), os.O_CREATE|os.O_RDWR, 0600))
}

func stateLockHeld(state, name string) (bool, error) {
	lock, err := takeLock(os.Open(filepath.Join(state, name)))
	switch {
	case errors.Is(err, errLocked):
		return true, nil
	case errors.Is(err, os.ErrNotExist):
		return false, nil
	case err != nil:
		return false, err
	default:
		return false, lock.Close()
	}
}

func daemonRunStatus(state string, servicePID int) (bool, string, error) {
	file, err := os.Open(filepath.Join(state, runLockFile))
	if errors.Is(err, os.ErrNotExist) {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	defer file.Close()
	switch err := platformLock(file); {
	case err == nil:
		return false, "", nil
	case !errors.Is(err, errLocked):
		return false, "", fmt.Errorf("lock %s: %w", file.Name(), err)
	}
	var pid int
	var loaded string
	if _, err := fmt.Fscanln(io.LimitReader(file, 256), &pid, &loaded); err != nil || pid <= 0 {
		return true, "", nil
	}
	if servicePID > 0 && pid != servicePID || !platformProcessAlive(pid) {
		return true, "", nil
	}
	return true, loaded, nil
}

func recordRunningVersion(lock *os.File) error {
	n, err := fmt.Fprintln(lock, os.Getpid(), version)
	if err != nil {
		return err
	}
	return lock.Truncate(int64(n))
}

func foreground(ctx context.Context, args []string, state string) error {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	managed := flags.Bool("service", false, "")
	flags.Usage = func() {
		fmt.Fprintln(flags.Output(), localText(
			"Usage: sophia-daemon-cli run\nAccept Sophia tasks in this terminal until Ctrl+C. Use service install for daily background operation.",
			"用法：sophia-daemon-cli run\n在当前终端接收 Sophia 任务，按 Ctrl+C 停止。日常后台运行请用 service install。"))
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("run takes no arguments")
	}
	if *managed {
		if err := openServiceLog(state); err != nil {
			return err
		}
	}
	alreadyRunning := localText("Sophia daemon is already running. See sophia-daemon-cli service status.",
		"Sophia daemon 已在运行。用 sophia-daemon-cli service status 查看状态。")
	lock, err := lockStateFile(state, runLockFile)
	if errors.Is(err, errLocked) && !*managed {
		fmt.Println(alreadyRunning)
		return nil
	}
	if err != nil {
		return pairingError(err)
	}
	defer lock.Close()
	config, err := loadConfig(filepath.Join(state, pairingFile))
	if err != nil {
		return pairingError(err)
	}
	if uninstalling, err := stateLockHeld(state, stopFile); err != nil || uninstalling {
		return err
	}
	// Older service files run without the service flag and can precede the run lock.
	if !*managed {
		settings, err := serviceSettings(state)
		if err != nil {
			return err
		}
		info, _ := platformServiceInfo(ctx, settings)
		if info.pid != 0 && info.pid != os.Getpid() && (info.state == "" || sameState(info.state, state)) {
			fmt.Println(alreadyRunning)
			return nil
		}
		*managed = info.pid == os.Getpid()
	}
	binary, err := executablePath()
	if err != nil {
		return err
	}
	if err := recordRunningVersion(lock); err != nil {
		logger.Warnf(ctx, "Could not record the running Sophia daemon version: %v", err)
	}
	worker, err := daemon.NewRunner(ctx, state)
	if err != nil {
		return err
	}
	if !*managed {
		fmt.Println(localText("Sophia daemon is running in this terminal. It will connect to Sophia and accept tasks. Press Ctrl+C to stop.",
			"Sophia daemon 正在当前终端运行，将连接 Sophia 并接收任务。按 Ctrl+C 停止。"))
	}
	updateCtx, stopUpdates := context.WithCancel(ctx)
	updatesDone := make(chan struct{})
	go func() {
		defer close(updatesDone)
		checkForUpdates(updateCtx, binary)
	}()
	defer func() {
		stopUpdates()
		<-updatesDone
	}()

	var retryActivationAt time.Time
	for {
		session, stop := context.WithCancel(ctx)
		restart := make(chan struct{})
		watcherDone := make(chan struct{})
		go func() {
			defer close(watcherDone)
			watchDaemon(session, stop, state, binary, retryActivationAt, restart)
		}()
		err := (daemon.Client{Restart: restart}).Run(session, config, worker, daemon.HostInfo(version))
		stop()
		<-watcherDone
		if !errors.Is(err, daemon.ErrRestartRequested) || ctx.Err() != nil {
			return err
		}
		uninstalling, err := stateLockHeld(state, stopFile)
		if err != nil || uninstalling {
			return err
		}
		if err := activateDaemonUpdate(ctx, binary); err != nil {
			logger.Warnf(ctx, "Could not activate the daemon update: %v", err)
			retryActivationAt = time.Now().Add(daemonActivationRetry)
		}
	}
}

func watchDaemon(ctx context.Context, stop context.CancelFunc, state, binary string, retryAt time.Time, restart chan<- struct{}) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	var checkedBinary os.FileInfo
	if _, ok := releaseVersion(version); !ok || !updatesSupported() {
		restart = nil
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		uninstalling, _ := stateLockHeld(state, stopFile)
		if uninstalling {
			stop()
			return
		}
		if restart == nil || time.Now().Before(retryAt) {
			continue
		}
		current, err := os.Stat(binary)
		if err != nil || checkedBinary != nil && os.SameFile(checkedBinary, current) {
			continue
		}
		installed, err := binaryVersion(ctx, binary)
		if err != nil {
			if ctx.Err() == nil {
				logger.Warnf(ctx, "Could not check the installed Sophia daemon version: %v", err)
				retryAt = time.Now().Add(daemonActivationRetry)
			}
			continue
		}
		checkedBinary = current
		if newerRelease(version, installed) {
			close(restart)
			restart = nil
		}
	}
}

func uninstall(ctx context.Context, args []string, state string, explicitState bool) error {
	flags := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	localOnly := flags.Bool("local-only", false, localText("remove this installation without contacting Sophia", "只清理本机，跳过服务端撤销"))
	flags.Usage = func() {
		fmt.Fprintln(flags.Output(), localText(
			"Usage: sophia-daemon-cli uninstall [--local-only]\nRevoke the pairing, remove the background service, wait for the daemon to stop, and delete its local installation.",
			"用法：sophia-daemon-cli uninstall [--local-only]\n取消配对、移除后台服务，等待 daemon 停止后删除本机安装文件。"))
		flags.PrintDefaults()
	}
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("uninstall takes no positional arguments")
	}
	cfg, err := serviceSettings(state)
	if err != nil {
		return err
	}
	info, err := platformServiceInfo(ctx, cfg)
	if err != nil {
		return err
	}
	if info.state != "" && !sameState(info.state, state) {
		_, statErr := os.Stat(filepath.Join(state, pairingFile))
		if explicitState || !errors.Is(statErr, os.ErrNotExist) {
			return fmt.Errorf(localText("The service uses a different state directory. Run sophia-daemon-cli --state-dir %q uninstall.",
				"后台服务使用了不同的状态目录。请执行 sophia-daemon-cli --state-dir %q uninstall。"), info.state)
		}
		state, cfg.state = info.state, info.state
	}
	if err := os.MkdirAll(state, 0700); err != nil {
		return err
	}
	stateLock, err := lockDirectory(state)
	if err != nil {
		return err
	}
	defer stateLock.Close()
	binary, err := executablePath()
	if err != nil {
		return err
	}
	if !*localOnly {
		if err := revokePairing(ctx, state); err != nil {
			return err
		}
	}

	fmt.Println(localText("Stopping the daemon and removing its local installation…", "正在停止 daemon 并清理本机安装…"))
	stopping, err := lockStateFile(state, stopFile)
	if err != nil {
		return err
	}
	defer stopping.Close()
	defer removeFile(filepath.Join(state, stopFile))
	if err := platformService(ctx, "uninstall", cfg); err != nil {
		return err
	}
	wait, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	runLock, err := waitForLock(wait, func() (*os.File, error) { return lockStateFile(state, runLockFile) })
	if err != nil {
		return fmt.Errorf("wait for Sophia daemon to stop: %w", err)
	}
	defer runLock.Close()
	binDir := filepath.Dir(binary)
	if !sameState(binDir, state) {
		updateLock, err := waitForLock(wait, func() (*os.File, error) { return lockDirectory(binDir) })
		if err != nil {
			return fmt.Errorf("wait for the daemon installer: %w", err)
		}
		defer updateLock.Close()
	}

	if err := removeDaemonState(state); err != nil {
		return err
	}
	if err := removeFile(binary); err != nil {
		return err
	}
	if *localOnly {
		fmt.Println(localText("Sophia daemon removed from this machine. Revoke its pairing in Sophia if it is still listed.",
			"本机卸载完成。如果 Sophia 仍显示这个执行环境，请在 Sophia 中撤销配对。"))
	} else {
		fmt.Println(localText("Sophia daemon unpaired and uninstalled.", "Sophia daemon 已取消配对并卸载。"))
	}
	return nil
}

func revokePairing(ctx context.Context, state string) error {
	config, err := loadConfig(filepath.Join(state, pairingFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err == nil {
		fmt.Println(localText("Revoking the pairing in Sophia…", "正在向 Sophia 撤销配对…"))
		err = (daemon.Client{}).Unpair(ctx, config)
	}
	if err != nil {
		return fmt.Errorf(localText("Could not revoke the pairing. Retry uninstall or use uninstall --local-only to remove this installation: %w",
			"未能撤销配对。请重试，或用 uninstall --local-only 只清理本机：%w"), err)
	}
	return nil
}

func waitForLock(ctx context.Context, lock func() (*os.File, error)) (*os.File, error) {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		file, err := lock()
		if !errors.Is(err, errLocked) {
			return file, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-ticker.C:
		}
	}
}

func removeDaemonState(state string) error {
	for _, name := range []string{"accounts", "proxy", "attachments", "provider-probe", "shell", "codex-login"} {
		if err := os.RemoveAll(filepath.Join(state, name)); err != nil {
			return err
		}
	}
	for _, name := range []string{"providers.json", "codex-accounts.json", "daemon.log", pairingFile, runLockFile, stopFile} {
		if err := removeFile(filepath.Join(state, name)); err != nil {
			return err
		}
	}
	entries, err := os.ReadDir(state)
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return removeFile(state)
	}
	return nil
}
