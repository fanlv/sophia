//go:build unix && !darwin

package systemstats

import (
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/shirou/gopsutil/v4/disk"
)

func localDiskLocations(ctx context.Context, _ string) ([]diskLocation, error) {
	partitions, err := disk.PartitionsWithContext(ctx, true)
	byDevice := make(map[string]diskLocation)
	for _, partition := range partitions {
		device := partition.Device
		if (partition.Fstype != "zfs" && !strings.HasPrefix(device, "/dev/")) ||
			strings.HasPrefix(device, "/dev/loop") || strings.HasPrefix(device, "/dev/zram") ||
			strings.HasPrefix(device, "/dev/ram") {
			continue
		}
		// Prefer the shorter mount path when a filesystem has bind mounts.
		if current, ok := byDevice[device]; !ok || len(partition.Mountpoint) < len(current.path) {
			byDevice[device] = diskLocation{path: partition.Mountpoint, device: device}
		}
	}
	return slices.Collect(maps.Values(byDevice)), err
}
