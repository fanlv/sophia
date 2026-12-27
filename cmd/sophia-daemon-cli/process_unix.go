//go:build darwin || linux

package main

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

func platformLock(file *os.File) error {
	err := unix.Flock(int(file.Fd()), unix.LOCK_EX|unix.LOCK_NB)
	if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
		return errLocked
	}
	return err
}

func platformProcessAlive(pid int) bool {
	return unix.Kill(pid, 0) == nil
}

func execDaemon(binary string) error {
	return unix.Exec(binary, append([]string{binary}, os.Args[1:]...), os.Environ())
}
