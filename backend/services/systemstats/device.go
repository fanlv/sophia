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
	disks.Go(func() { report.Disk = deviceDisk(metadataCtx, sample.Disk) })
	disks.Go(func() { report.DataDisk = deviceDisk(metadataCtx, sample.DataDisk) })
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

func deviceDisk(ctx context.Context, usage *model.SystemDiskStats) *model.SystemDiskStats {
	if usage == nil {
		return nil
	}
	report := *usage
	report.SolidState = diskSolidState(ctx, usage.Path)
	return &report
}
