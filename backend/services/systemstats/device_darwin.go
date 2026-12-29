package systemstats

import (
	"context"
	"strings"

	"golang.org/x/sys/unix"
)

func diskSolidState(ctx context.Context, path string) *bool {
	device := path
	if !strings.HasPrefix(device, "/dev/disk") {
		var volume unix.Statfs_t
		if err := unix.Statfs(path, &volume); err != nil {
			return nil
		}
		device = unix.ByteSliceToString(volume.Mntfromname[:])
		if !strings.HasPrefix(device, "/dev/disk") {
			return nil
		}
	}
	var info struct{ SolidState *bool }
	if err := readDiskutil(ctx, &info, "info", "-plist", device); err != nil {
		return nil
	}
	return info.SolidState
}
