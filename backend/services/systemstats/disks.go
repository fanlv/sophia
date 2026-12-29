package systemstats

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/shirou/gopsutil/v4/disk"

	"github.com/fanlv/sophia/backend/types/model"
	quartetpath "github.com/fanlv/sophia/backend/types/path"
)

type diskLocation struct {
	path, name, device string
	unmountedCapacity  uint64
}

func collectDisks(ctx context.Context, report *model.SystemStats, dataPath string) {
	systemPath, err := systemDiskPath()
	if err == nil {
		report.Disk, err = readDisk(ctx, systemPath)
	}
	if err != nil {
		report.Errors = append(report.Errors, fmt.Sprintf("collect system disk: %v", err))
	}
	collectDataDisk(ctx, report, systemPath, dataPath)
	for _, volume := range []*model.SystemDiskStats{report.Disk, report.DataDisk} {
		if volume != nil {
			report.Disks = append(report.Disks, volume)
		}
	}

	listCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	locations, err := localDiskLocations(listCtx, systemPath)
	cancel()
	if err != nil {
		report.Errors = append(report.Errors, fmt.Sprintf("list local disks: %v", err))
	}
	slices.SortFunc(locations, func(a, b diskLocation) int { return cmp.Compare(a.path, b.path) })
	for _, location := range locations {
		if location.unmountedCapacity != 0 {
			report.Disks = append(report.Disks, &model.SystemDiskStats{
				Path: location.path, Name: location.name, Device: location.device,
				TotalBytes: location.unmountedCapacity, UsageUnavailable: true,
			})
			continue
		}
		if volume := matchingVolume(report, location.path); volume != nil {
			volume.Name, volume.Device = location.name, location.device
			continue
		}
		volume, err := readDisk(ctx, location.path)
		if err != nil {
			report.Errors = append(report.Errors, err.Error())
			volume = &model.SystemDiskStats{Path: location.path, UsageUnavailable: true}
		}
		volume.Name, volume.Device = location.name, location.device
		report.Disks = append(report.Disks, volume)
	}
}

func matchingVolume(report *model.SystemStats, path string) *model.SystemDiskStats {
	for _, volume := range []*model.SystemDiskStats{report.Disk, report.DataDisk} {
		if volume == nil {
			continue
		}
		if volume.Path == path {
			return volume
		}
		same, _ := sameVolume(volume.Path, path)
		if same {
			return volume
		}
	}
	return nil
}

func collectDataDisk(ctx context.Context, report *model.SystemStats, systemPath, dataPath string) {
	var err error
	if dataPath == "" {
		dataPath, err = quartetpath.LocalMemoryDir()
		if err != nil {
			report.Errors = append(report.Errors, fmt.Sprintf("resolve data disk: %v", err))
			return
		}
	}
	if report.Disk != nil {
		same, err := sameVolume(systemPath, dataPath)
		if err != nil {
			report.Errors = append(report.Errors, fmt.Sprintf("compare system and data disks: %v", err))
			return
		}
		if same {
			return
		}
	}
	report.DataDisk, err = readDisk(ctx, dataPath)
	if err != nil {
		report.Errors = append(report.Errors, fmt.Sprintf("collect data disk: %v", err))
	}
}

func readDisk(ctx context.Context, path string) (*model.SystemDiskStats, error) {
	usage, err := disk.UsageWithContext(ctx, path)
	if err != nil {
		return nil, fmt.Errorf("read disk usage for %q: %w", path, err)
	}
	if usage.Total == 0 {
		return nil, fmt.Errorf("read disk usage for %q: total capacity is zero", path)
	}
	// Count reserved space and space used by sibling APFS volumes as occupied.
	available := min(usage.Free, usage.Total)
	used := usage.Total - available
	return &model.SystemDiskStats{
		Path: path, Filesystem: usage.Fstype, TotalBytes: usage.Total, UsedBytes: used, AvailableBytes: available,
		UsagePercent: 100 * float64(used) / float64(usage.Total),
	}, nil
}
