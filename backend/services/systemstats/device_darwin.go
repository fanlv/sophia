package systemstats

import (
	"context"
	"encoding/xml"
	"os/exec"
	"strings"

	"golang.org/x/sys/unix"
)

func diskSolidState(ctx context.Context, path string) *bool {
	var volume unix.Statfs_t
	if err := unix.Statfs(path, &volume); err != nil {
		return nil
	}
	device := unix.ByteSliceToString(volume.Mntfromname[:])
	if !strings.HasPrefix(device, "/dev/disk") {
		return nil
	}
	data, err := exec.CommandContext(ctx, "/usr/sbin/diskutil", "info", "-plist", device).Output()
	if err != nil {
		return nil
	}
	var plist struct {
		Dict struct {
			Entries []struct {
				XMLName xml.Name
				Value   string `xml:",chardata"`
			} `xml:",any"`
		} `xml:"dict"`
	}
	if err := xml.Unmarshal(data, &plist); err != nil {
		return nil
	}
	entries := plist.Dict.Entries
	for index := 0; index+1 < len(entries); index++ {
		entry := entries[index]
		if entry.XMLName.Local == "key" && entry.Value == "SolidState" {
			value := entries[index+1].XMLName.Local
			switch value {
			case "true", "false":
				solidState := value == "true"
				return &solidState
			}
		}
	}
	return nil
}
