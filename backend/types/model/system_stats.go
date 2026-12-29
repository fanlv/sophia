package model

import "time"

// SystemStats describes the local or remote execution host. Disk and DataDisk
// identify the system volume and the separate Sophia data volume, if present.
type SystemStats struct {
	Hostname        string             `json:"hostname"`
	Platform        string             `json:"platform,omitempty"`
	PlatformVersion string             `json:"platformVersion,omitempty"`
	KernelVersion   string             `json:"kernelVersion,omitempty"`
	SampledAt       time.Time          `json:"sampledAt"`
	CPU             *SystemCPUStats    `json:"cpu"`
	Memory          *SystemMemoryStats `json:"memory"`
	Disk            *SystemDiskStats   `json:"disk"`
	DataDisk        *SystemDiskStats   `json:"dataDisk,omitempty"`
	Disks           []*SystemDiskStats `json:"disks,omitempty"`
	Errors          []string           `json:"errors"`
}

type SystemCPUStats struct {
	Model        string  `json:"model"`
	LogicalCores int     `json:"logicalCores"`
	UsagePercent float64 `json:"usagePercent"`
}

type SystemMemoryStats struct {
	TotalBytes     uint64  `json:"totalBytes"`
	UsedBytes      uint64  `json:"usedBytes"`
	AvailableBytes uint64  `json:"availableBytes"`
	UsagePercent   float64 `json:"usagePercent"`
}

type SystemDiskStats struct {
	Path             string  `json:"path"`
	Name             string  `json:"name,omitempty"`
	Device           string  `json:"device,omitempty"`
	Filesystem       string  `json:"filesystem,omitempty"`
	SolidState       *bool   `json:"solidState,omitempty"`
	TotalBytes       uint64  `json:"totalBytes"`
	UsedBytes        uint64  `json:"usedBytes"`
	AvailableBytes   uint64  `json:"availableBytes"`
	UsagePercent     float64 `json:"usagePercent"`
	UsageUnavailable bool    `json:"usageUnavailable,omitempty"`
}
