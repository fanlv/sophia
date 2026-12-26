package systemstats

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

func diskSolidState(_ context.Context, path string) *bool {
	var stat unix.Stat_t
	if err := unix.Stat(path, &stat); err != nil {
		return nil
	}
	device, err := filepath.EvalSymlinks(fmt.Sprintf("/sys/dev/block/%d:%d", unix.Major(stat.Dev), unix.Minor(stat.Dev)))
	if err != nil || strings.HasPrefix(device, "/sys/devices/virtual/") {
		return nil
	}
	if _, err := os.Stat(filepath.Join(device, "partition")); err == nil {
		device = filepath.Dir(device)
	}
	rotational, err := os.ReadFile(filepath.Join(device, "queue", "rotational"))
	if err != nil {
		return nil
	}
	value := strings.TrimSpace(string(rotational))
	switch value {
	case "0", "1":
		solidState := value == "0"
		return &solidState
	default:
		return nil
	}
}
