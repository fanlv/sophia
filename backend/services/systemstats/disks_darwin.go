package systemstats

import (
	"context"
	"fmt"
	"os/exec"
	"slices"
	"strings"

	"howett.net/plist"
)

type diskutilVolume struct {
	DeviceIdentifier   string
	Size               uint64
	VolumeName         string
	MountPoint         string
	Partitions         []diskutilVolume
	APFSPhysicalStores []struct{ DeviceIdentifier string }
	APFSVolumes        []diskutilVolume
}

func localDiskLocations(ctx context.Context, systemPath string) ([]diskLocation, error) {
	var physical, all struct{ AllDisksAndPartitions []diskutilVolume }
	if err := readDiskutil(ctx, &physical, "list", "-plist", "physical"); err != nil {
		return nil, err
	}

	var locations []diskLocation
	owners := make(map[string]string)
	hasMount := make(map[string]bool)
	addMount := func(volume diskutilVolume, devices []string) {
		path := volume.MountPoint
		// Show the writable system volume and omit its boot snapshot and
		// auxiliary macOS mounts.
		if path == "" || (path == "/" && systemPath != "" && systemPath != "/") ||
			(strings.HasPrefix(path, "/System/Volumes/") && path != systemPath) {
			return
		}
		locations = append(locations, diskLocation{path: path, name: volume.VolumeName, device: strings.Join(devices, ", ")})
		for _, device := range devices {
			hasMount[device] = true
		}
	}
	for _, drive := range physical.AllDisksAndPartitions {
		device := "/dev/" + drive.DeviceIdentifier
		owners[drive.DeviceIdentifier] = device
		addMount(drive, []string{device})
		for _, partition := range drive.Partitions {
			owners[partition.DeviceIdentifier] = device
			addMount(partition, []string{device})
		}
	}

	// APFS volume devices are synthesized. Use their physical stores to
	// include external drives and exclude disk images and simulator runtimes.
	if err := readDiskutil(ctx, &all, "list", "-plist"); err != nil {
		return locations, err
	}
	for _, container := range all.AllDisksAndPartitions {
		var devices []string
		for _, store := range container.APFSPhysicalStores {
			if device, ok := owners[store.DeviceIdentifier]; ok && !slices.Contains(devices, device) {
				devices = append(devices, device)
			}
		}
		if len(devices) == 0 {
			continue
		}
		for _, volume := range container.APFSVolumes {
			addMount(volume, devices)
		}
	}
	for _, drive := range physical.AllDisksAndPartitions {
		device := owners[drive.DeviceIdentifier]
		if !hasMount[device] && drive.Size > 0 {
			locations = append(locations, diskLocation{
				path: device, name: drive.VolumeName, device: device, unmountedCapacity: drive.Size,
			})
		}
	}
	return locations, nil
}

func readDiskutil(ctx context.Context, destination any, args ...string) error {
	data, err := exec.CommandContext(ctx, "/usr/sbin/diskutil", args...).Output()
	if err != nil {
		if exit, ok := err.(*exec.ExitError); ok && len(exit.Stderr) > 0 {
			return fmt.Errorf("diskutil %s: %w\n%s", strings.Join(args, " "), err, exit.Stderr)
		}
		return fmt.Errorf("diskutil %s: %w", strings.Join(args, " "), err)
	}
	if _, err := plist.Unmarshal(data, destination); err != nil {
		return fmt.Errorf("decode diskutil %s: %w", strings.Join(args, " "), err)
	}
	return nil
}
