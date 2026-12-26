//go:build !darwin && !linux

package main

import (
	"context"
	"fmt"
	"runtime"
)

func platformService(_ context.Context, action string, _ serviceConfig) error {
	if action == "uninstall" {
		return nil
	}
	return fmt.Errorf("daemon services are unsupported on %s", runtime.GOOS)
}

func platformServiceInfo(context.Context, serviceConfig) (serviceInfo, error) {
	return serviceInfo{}, nil
}

func openServiceLog(string) error { return nil }
