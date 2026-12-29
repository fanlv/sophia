package systemstats

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func localDiskLocations(ctx context.Context, _ string) ([]diskLocation, error) {
	var volume [windows.MAX_PATH + 1]uint16
	handle, err := windows.FindFirstVolume(&volume[0], uint32(len(volume)))
	if err != nil {
		return nil, err
	}
	defer windows.FindVolumeClose(handle)

	var locations []diskLocation
	var mountErrors error
	for {
		if err := ctx.Err(); err != nil {
			return locations, errors.Join(mountErrors, err)
		}
		root := &volume[0]
		kind := windows.GetDriveType(root)
		if kind == windows.DRIVE_FIXED || kind == windows.DRIVE_REMOVABLE {
			mount, err := firstVolumeMount(root)
			if err != nil {
				mountErrors = errors.Join(mountErrors, fmt.Errorf("read mount paths for %q: %w", windows.UTF16ToString(volume[:]), err))
			} else if mount != "" {
				var name [windows.MAX_PATH + 1]uint16
				_ = windows.GetVolumeInformation(root, &name[0], uint32(len(name)), nil, nil, nil, nil, 0)
				locations = append(locations, diskLocation{path: mount, name: windows.UTF16ToString(name[:])})
			}
		}
		err := windows.FindNextVolume(handle, &volume[0], uint32(len(volume)))
		if err == windows.ERROR_NO_MORE_FILES {
			return locations, mountErrors
		}
		if err != nil {
			return locations, errors.Join(mountErrors, err)
		}
	}
}

func firstVolumeMount(volume *uint16) (string, error) {
	paths := make([]uint16, windows.MAX_PATH+1)
	var required uint32
	err := windows.GetVolumePathNamesForVolumeName(volume, &paths[0], uint32(len(paths)), &required)
	if err == windows.ERROR_MORE_DATA {
		paths = make([]uint16, required)
		err = windows.GetVolumePathNamesForVolumeName(volume, &paths[0], required, &required)
	}
	if err != nil {
		return "", err
	}
	// A volume can have a drive letter and several folder mount paths.
	// UTF16ToString stops at the first NUL in the list of equivalent paths.
	return windows.UTF16ToString(paths), nil
}

func systemDiskPath() (string, error) {
	path, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return "", err
	}
	return volumeMountPath(path)
}

func sameVolume(first, second string) (bool, error) {
	firstMount, err := volumeMountPath(first)
	if err != nil {
		return false, err
	}
	secondMount, err := volumeMountPath(second)
	if err != nil {
		return false, err
	}
	if strings.EqualFold(firstMount, secondMount) {
		return true, nil
	}
	firstRoot, _ := windows.UTF16PtrFromString(firstMount)
	secondRoot, _ := windows.UTF16PtrFromString(secondMount)
	firstVolume, _ := volumeName(firstRoot)
	secondVolume, _ := volumeName(secondRoot)
	return firstVolume != "" && strings.EqualFold(firstVolume, secondVolume), nil
}

func volumeName(root *uint16) (string, error) {
	var name [windows.MAX_PATH + 1]uint16
	if err := windows.GetVolumeNameForVolumeMountPoint(root, &name[0], uint32(len(name))); err != nil {
		return "", err
	}
	return windows.UTF16ToString(name[:]), nil
}

func volumeMountPath(path string) (string, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	name, err := windows.UTF16PtrFromString(resolved)
	if err != nil {
		return "", err
	}
	var mount [windows.MAX_PATH + 1]uint16
	if err := windows.GetVolumePathName(name, &mount[0], uint32(len(mount))); err != nil {
		return "", fmt.Errorf("get volume mount path for %q: %w", path, err)
	}
	return windows.UTF16ToString(mount[:]), nil
}
