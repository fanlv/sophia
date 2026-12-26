//go:build !darwin && !linux

package systemstats

import "context"

func diskSolidState(context.Context, string) *bool { return nil }
