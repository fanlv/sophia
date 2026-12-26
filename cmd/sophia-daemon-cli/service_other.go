//go:build !darwin && !linux

package main

import (
	"context"
	"fmt"
	"runtime"
)

func platformService(context.Context, string, serviceConfig) error {
	return fmt.Errorf("daemon services are unsupported on %s", runtime.GOOS)
}
