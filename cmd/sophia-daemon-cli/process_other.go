//go:build !darwin && !linux

package main

import (
	"fmt"
	"os"
	"runtime"
)

func platformLock(*os.File) error { return nil }

func execDaemon(string) error {
	return fmt.Errorf("automatic restart is unsupported on %s", runtime.GOOS)
}
