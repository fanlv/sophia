package acp

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/types/consts"
	"golang.org/x/sys/unix"
)

// CleanupOrphanedConns is a fallback if both the backend and the pipe guard
// died. Never adopt an old unmarked group, a live provider, or a group from
// another installation (in particular an E2E run with its own LOCAL_MEMORY).
func CleanupOrphanedConns() {
	root := os.Getenv("LOCAL_MEMORY")
	if root == "" {
		return
	}
	processes, err := unix.SysctlKinfoProcSlice("kern.proc.uid", os.Geteuid())
	if err != nil {
		return
	}
	names := map[string]bool{"node": true, "bun": true, "sh": true, "bash": true}
	for name := range orphanCleanupKeywords() {
		names[filepath.Base(name)] = true
	}
	for _, entry := range processes {
		pid := int(entry.Proc.P_pid)
		if pid <= 1 || entry.Eproc.Ppid != 1 || entry.Eproc.Pgid != entry.Proc.P_pid || !names[unix.ByteSliceToString(entry.Proc.P_comm[:])] {
			continue
		}
		start := entry.Proc.P_starttime
		if !ownedOrphanGroup(pid, start, root) {
			continue
		}
		logger.Infof(context.Background(), "[ACP] retiring abandoned provider group pid=%d", pid)
		if syscall.Kill(-pid, syscall.SIGTERM) == nil {
			time.AfterFunc(gracefulShutdownTimeout, func() {
				if ownedOrphanGroup(pid, start, root) {
					_ = syscall.Kill(-pid, syscall.SIGKILL)
				}
			})
		}
	}
}

func ownedOrphanGroup(pid int, start unix.Timeval, root string) bool {
	members, err := unix.SysctlKinfoProcSlice("kern.proc.pgrp", pid)
	if err != nil || len(members) == 0 {
		return false
	}
	for _, m := range members {
		if int(m.Eproc.Ucred.Uid) != os.Geteuid() || int(m.Eproc.Pgid) != pid {
			return false
		}
		args, err := unix.SysctlRaw("kern.procargs2", int(m.Proc.P_pid))
		if err != nil || !providerEnvironment(args, pid, root) {
			return false
		}
	}
	// Recheck identity immediately before signalling, including on escalation.
	leader, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	return err == nil && leader.Proc.P_starttime == start && leader.Eproc.Ppid == 1 && int(leader.Eproc.Pgid) == pid
}

// KERN_PROCARGS2 contains argc, a padded executable path, argv, then envp.
// Only exact environment entries count. Never log the argument buffer.
func providerEnvironment(data []byte, group int, root string) bool {
	if len(data) < 4 {
		return false
	}
	argc := binary.NativeEndian.Uint32(data)
	_, rest, ok := bytes.Cut(data[4:], []byte{0})
	if !ok || argc == 0 {
		return false
	}
	rest = bytes.TrimLeft(rest, "\x00")
	for ; argc > 0; argc-- {
		_, rest, ok = bytes.Cut(rest, []byte{0})
		if !ok {
			return false
		}
	}
	marker := ACPChildMarkerEnv + "=" + ACPChildMarkerValue
	id := consts.EnvKeyACPGroup + "=" + strconv.Itoa(group)
	scope := "LOCAL_MEMORY=" + root
	var marked, ownID, sameRoot bool
	for item := range bytes.SplitSeq(rest, []byte{0}) {
		if len(item) == 0 {
			break
		}
		switch string(item) {
		case marker:
			marked = true
		case id:
			ownID = true
		case scope:
			sameRoot = true
		}
	}
	return marked && ownID && sameRoot
}
