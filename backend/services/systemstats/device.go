package systemstats

import (
	"context"
	"fmt"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
	"github.com/shirou/gopsutil/v4/host"
)

// GetDeviceStats adds platform and disk metadata to the cached usage sample.
func (s *Service) GetDeviceStats(ctx context.Context) (*model.SystemStats, error) {
	sample, err := s.Get(ctx)
	if err != nil {
		return nil, err
	}
	metadataCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	report := *sample
	report.Errors = slices.Clone(sample.Errors)
	var disks sync.WaitGroup
	enriched := make(map[*model.SystemDiskStats]*model.SystemDiskStats)
	withMetadata := func(disk *model.SystemDiskStats) *model.SystemDiskStats {
		if disk == nil {
			return nil
		}
		if existing := enriched[disk]; existing != nil {
			return existing
		}
		copy := *disk
		enriched[disk] = &copy
		disks.Go(func() { copy.SolidState = diskSolidState(metadataCtx, disk.Path) })
		return &copy
	}
	report.Disk = withMetadata(sample.Disk)
	report.DataDisk = withMetadata(sample.DataDisk)
	report.Disks = slices.Clone(sample.Disks)
	for index, disk := range sample.Disks {
		report.Disks[index] = withMetadata(disk)
	}
	report.Platform, _, report.PlatformVersion, err = host.PlatformInformationWithContext(metadataCtx)
	if err != nil {
		report.Errors = append(report.Errors, fmt.Sprintf("read operating system version: %v", err))
	}
	if runtime.GOOS == "darwin" {
		report.Platform = "macOS"
	}
	report.KernelVersion, err = host.KernelVersionWithContext(metadataCtx)
	if err != nil {
		report.Errors = append(report.Errors, fmt.Sprintf("read kernel version: %v", err))
	}
	disks.Wait()
	return &report, nil
}
