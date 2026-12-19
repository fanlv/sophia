package install

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/executil"
)

// AntigravityInstallSteps selects between the vendor CLI and the ACP Registry
// runtime. An empty component keeps the combined flow for existing callers.
func AntigravityInstallSteps(steps []InstallStep, component string) []InstallStep {
	if component == "" {
		return steps
	}
	selected := make([]InstallStep, 0, len(steps))
	for _, step := range steps {
		if (step.Program == InternalProgramInstallAntigravityACP) == (component == "runtime") {
			selected = append(selected, step)
		}
	}
	return selected
}

func (s InstallSpec) UninstallPlan(ctx context.Context, platform Platform, installed Status, component string, env map[string]string) ([]InstallStep, error) {
	uninstall := s.StepsForUninstall(platform)
	if len(uninstall) == 0 {
		return nil, fmt.Errorf("there is no automatic uninstall for this platform")
	}
	if s.ACPRegistryID != "" && component != "" {
		paths := []string{executil.AntigravityACPUnixRootRel, executil.AntigravityACPUnixLauncherRel}
		if platform == PlatformWindows {
			paths = []string{executil.AntigravityACPWindowsRootRel}
		}
		if component == "cli" {
			paths = []string{executil.AntigravityACPUnixCLIRel}
			if platform == PlatformWindows {
				paths = []string{executil.AntigravityACPWindowsCLIRel}
			}
			installed.ACPProgram = ExecutableStatus{}
		} else {
			installed.Bin = ExecutableStatus{}
		}
		uninstall = []InstallStep{RemovePathsStep(paths...)}
	}

	var npmRoot string
	var rootErr error
	result := make([]InstallStep, 0, len(uninstall))
	for _, step := range uninstall {
		switch {
		case step.Program == "npm" && len(step.Args) == 3 && step.Args[0] == "uninstall" && step.Args[1] == "-g":
			pkg := step.Args[2]
			executable := s.NPMExecutable(platform, installed, pkg)
			dir := npmPackageDir(executable, pkg)
			if dir == "" {
				continue
			}
			if npmRoot == "" && rootErr == nil {
				npmRoot, rootErr = globalNPMRoot(ctx, env)
			}
			if rootErr != nil {
				continue
			}
			expected := filepath.Join(realPath(npmRoot), filepath.FromSlash(pkg))
			if pathWithin(dir, expected) && pathWithin(expected, dir) {
				result = append(result, step)
			}
		case step.Program == InternalProgramRemovePaths:
			home, err := os.UserHomeDir()
			if err != nil {
				return nil, fmt.Errorf("find the AI Provider installation home: %w", err)
			}
			for _, path := range step.Args {
				root := filepath.Join(home, filepath.FromSlash(path))
				if ownsExecutable(root, installed.Bin) || ownsExecutable(root, installed.ACPProgram) {
					result = append(result, step)
					break
				}
			}
		case step.Program == "rm" && len(step.Args) == 2:
			if ownsExecutable(step.Args[1], installed.Bin) {
				result = append(result, step)
			}
		default:
			// Windows Kiro's fixed product uninstall resolves its installed MSI.
			path := strings.ToLower(filepath.ToSlash(installed.Bin.ResolvedPath))
			if platform == PlatformWindows && installed.Bin.Executable == "kiro-cli" &&
				(strings.Contains(path, "/kiro-cli/") || strings.Contains(path, "/kiro cli/")) {
				result = append(result, step)
			}
		}
	}
	if len(result) > 0 {
		return result, nil
	}
	if rootErr != nil {
		return nil, rootErr
	}
	for _, executable := range []ExecutableStatus{installed.Bin, installed.ACPProgram} {
		if manager := executablePackageManager(executable); manager != "" {
			return nil, fmt.Errorf("%s at %q is managed by %s; remove it through %s on the Sophia server", executable.Executable, executable.ResolvedPath, manager, manager)
		}
	}
	return nil, fmt.Errorf("the launcher at %q or %q is outside the managed installation; remove it with its original installer on the Sophia server", installed.Bin.ResolvedPath, installed.ACPProgram.ResolvedPath)
}

func ownsExecutable(root string, executable ExecutableStatus) bool {
	return executable.Installed && executablePackageManager(executable) == "" && (pathWithin(executable.ResolvedPath, root) ||
		pathWithin(realPath(executable.ResolvedPath), root))
}
