package probe

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/types/model"
)

// Sentinel errors of the built-in install flow; the HTTP layer maps them with
// errors.Is. Messages are wrapped with full context before reaching users.
var (
	ErrUnknownAIProviderID    = errors.New("unknown built-in AI Provider id")
	ErrAIProviderDeprecated   = errors.New("built-in AI Provider is deprecated")
	ErrManualInstallOnly      = errors.New("built-in AI Provider only supports manual installation")
	ErrAIProviderNotInstalled = errors.New("built-in AI Provider is not installed")
	ErrManualUpgradeOnly      = errors.New("installed AI Provider requires manual upgrade")
	ErrNotUninstallable       = errors.New("built-in AI Provider does not support automatic uninstall")
)

// installEnv returns the ACP environment configured for a built-in AI Provider. Every
// preset install, upgrade and uninstall step runs with it, so an AI Provider that
// needs a variable such as a proxy to reach its own vendor can be installed
// and removed with the same settings its runtime uses.
func (s *CacheService) installEnv(def ACPAIProviderDef) map[string]string {
	if s == nil || s.aiProviderEnv == nil {
		return nil
	}
	return s.aiProviderEnv(def.AIProviderID)
}

// InstallBuiltinAIProvider runs the preset install flow declared by the catalog
// entry for aiProviderID: execute the preset steps (skipped when already
// installed), re-run the unified installation check, then — only when
// installed — run a full ACP validation. The returned result carries every
// step's complete output, the recheck outcome, and the validation outcome;
// a failing install or validation is reported inside the result, not as an
// error. Errors are reserved for requests that cannot start an install at
// all (unknown/deprecated/manual-only AI Provider, another install in flight).
func (s *CacheService) InstallBuiltinAIProvider(ctx context.Context, aiProviderID string) (*model.AIProviderInstallResult, error) {
	return s.InstallBuiltinComponent(ctx, aiProviderID, "")
}

// UpgradeBuiltinAIProvider rechecks which CLI the host would launch and runs
// the catalog upgrade plan for that installation.
func (s *CacheService) UpgradeBuiltinAIProvider(ctx context.Context, aiProviderID string) (*model.AIProviderInstallResult, error) {
	return s.UpgradeBuiltinComponent(ctx, aiProviderID, "")
}

func (s *CacheService) UpgradeBuiltinComponent(ctx context.Context, aiProviderID, component string) (*model.AIProviderInstallResult, error) {
	return s.runBuiltinAIProviderInstall(ctx, aiProviderID, component, true, nil)
}

func (s *CacheService) InstallBuiltinComponent(ctx context.Context, aiProviderID, component string) (*model.AIProviderInstallResult, error) {
	return s.runBuiltinAIProviderInstall(ctx, aiProviderID, component, false, nil)
}

// ChangeBuiltinInstallation runs the local installer under the execution
// daemon's runtime maintenance lock. Validation runs after the lock is released.
func (s *CacheService) ChangeBuiltinInstallation(ctx context.Context, id, component, action string, acquire func() (func(), error)) (*model.AIProviderInstallResult, error) {
	switch action {
	case "install", "upgrade":
		return s.runBuiltinAIProviderInstall(ctx, id, component, action == "upgrade", acquire)
	case "uninstall":
		return s.uninstallBuiltinComponent(ctx, id, component, acquire)
	default:
		return nil, fmt.Errorf("unknown installation action %q", action)
	}
}

func acquireInstallMaintenance(acquire func() (func(), error)) (func(), error) {
	if acquire == nil {
		return func() {}, nil
	}
	release, err := acquire()
	if err != nil {
		return nil, err
	}
	return sync.OnceFunc(release), nil
}

func validateComponent(aiProviderID, component string) error {
	if component == "" || aiProviderID == "agy" && (component == "cli" || component == "runtime") {
		return nil
	}
	return fmt.Errorf("%w: no component %q for %q", ErrUnknownAIProviderID, component, aiProviderID)
}

func installedComponent(status aiproviderinstall.Status, component string) bool {
	switch component {
	case "cli":
		return status.Bin.Installed
	case "runtime":
		return status.ACPProgram.Installed
	default:
		return status.Installed
	}
}

func (s *CacheService) runBuiltinAIProviderInstall(ctx context.Context, aiProviderID, component string, upgrade bool, acquire func() (func(), error)) (*model.AIProviderInstallResult, error) {
	if err := validateComponent(aiProviderID, component); err != nil {
		return nil, err
	}
	def, ok := FindACPAIProviderByID(aiProviderID)
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownAIProviderID, aiProviderID)
	}
	if def.Deprecated {
		return nil, fmt.Errorf("%w: %q (%s)", ErrAIProviderDeprecated, aiProviderID, def.DisplayName)
	}
	platform := aiproviderinstall.CurrentPlatform()
	if (!upgrade && !def.Install.AutoInstallable(platform)) || (upgrade && !def.Install.AutoUpgradeable(platform)) {
		return nil, fmt.Errorf("%w: %q (%s): %s", ErrManualInstallOnly, aiProviderID, def.DisplayName, def.Install.Instructions)
	}

	release, err := aiproviderinstall.BeginOperation()
	if err != nil {
		return nil, err
	}
	defer release()
	endMaintenance, err := acquireInstallMaintenance(acquire)
	if err != nil {
		return nil, err
	}
	defer endMaintenance()

	checker := aiproviderinstall.Checker{}
	definition := aiproviderinstall.Definition{Bin: def.Bin, ACPProgram: def.ACPProgram}
	precheck := checker.Check(definition)
	if upgrade && def.Install.ACPRegistryID != "" && component == "" && precheck.Bin.Installed && !precheck.ACPProgram.Installed {
		component = "cli"
	}
	result := &model.AIProviderInstallResult{AIProviderID: aiProviderID, Component: component, Steps: []model.AIProviderInstallStepResult{}}
	if upgrade && !installedComponent(precheck, component) {
		return nil, fmt.Errorf("%w: %q (%s): %s", ErrAIProviderNotInstalled, aiProviderID, def.DisplayName, precheck.Error)
	}

	if upgrade || !installedComponent(precheck, component) || def.Install.ACPRegistryID != "" && component == "" && !precheck.Bin.Installed {
		env := s.installEnv(def)
		stepsToRun := aiproviderinstall.AntigravityInstallSteps(def.Install.StepsForInstall(platform), component)
		if upgrade {
			target, targetErr := checker.UpgradeTarget(precheck, def.CLIExecutableEnv, env)
			if targetErr != nil {
				return nil, fmt.Errorf("%w: %s: %w", ErrManualUpgradeOnly, def.DisplayName, targetErr)
			}
			stepsToRun, err = def.Install.UpgradeComponentPlan(ctx, platform, target, component, env)
			if err != nil {
				return nil, fmt.Errorf("%w: %s: %w", ErrManualUpgradeOnly, def.DisplayName, err)
			}
		}
		for _, step := range aiproviderinstall.RunSteps(ctx, stepsToRun, env) {
			result.Steps = append(result.Steps, model.AIProviderInstallStepResult{
				Display:    step.Display,
				Stdout:     step.Stdout,
				Stderr:     step.Stderr,
				ExitCode:   step.ExitCode,
				TimedOut:   step.TimedOut,
				Error:      step.Error,
				DurationMs: step.DurationMs,
			})
		}
		if component != "cli" {
			s.InvalidateAIProvider(aiProviderID)
		}
	}
	defer func() {
		if err := s.PersistNow(ctx); err != nil {
			logger.Warnf(ctx, "[probe] persist ACP cache after install: AI Provider=%s err=%v", aiProviderID, err)
		}
	}()

	// Unified recheck after the steps: a zero exit status with the binaries
	// still missing from the backend PATH still counts as not installed.
	recheck := checker.Check(definition)
	result.Installed = installedComponent(recheck, component)
	if !result.Installed {
		result.InstallError = recheck.Error
		if component == "cli" {
			result.InstallError = recheck.Bin.Error
		}
		return result, nil
	}
	for _, step := range result.Steps {
		if step.ExitCode == 0 && !step.TimedOut && step.Error == "" {
			continue
		}
		result.InstallError = fmt.Sprintf(
			"preset install step failed: %s (exit_code=%d timed_out=%t error=%s)",
			step.Display,
			step.ExitCode,
			step.TimedOut,
			step.Error,
		)
		return result, nil
	}

	if component == "cli" {
		return result, nil
	}
	endMaintenance()
	validation := &model.AIProviderValidationResult{}
	binding := catalog.BindingForBuiltin(def)
	entry, validateErr := ValidateBinding(ctx, binding, aiProviderEnvVersion(def.AIProviderID), nil)
	validation.AuthenticationRequired = entry.AuthenticationRequired
	if err := validateErr; err != nil {
		validation.Error = err.Error()
	} else {
		validation.OK = true
	}
	result.Validation = validation
	return result, nil
}

// UninstallBuiltinAIProvider runs the platform-specific automatic uninstall flow
// for aiProviderID, then re-runs the unified installation check.
// The returned result carries every step's complete output and the recheck
// outcome — a successful uninstall leaves Installed false. Unlike install,
// no ACP validation runs afterward. Errors are reserved for requests that
// cannot start an uninstall at all (unknown AI Provider, not uninstallable, another
// install/uninstall in flight).
func (s *CacheService) UninstallBuiltinAIProvider(ctx context.Context, aiProviderID string) (*model.AIProviderInstallResult, error) {
	return s.UninstallBuiltinComponent(ctx, aiProviderID, "")
}

func (s *CacheService) UninstallPlan(ctx context.Context, aiProviderID, component string) ([]aiproviderinstall.InstallStep, error) {
	if err := validateComponent(aiProviderID, component); err != nil {
		return nil, err
	}
	def, ok := FindACPAIProviderByID(aiProviderID)
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownAIProviderID, aiProviderID)
	}
	checker := aiproviderinstall.Checker{}
	env := s.installEnv(def)
	status := checker.Check(aiproviderinstall.Definition{Bin: def.Bin, ACPProgram: def.ACPProgram})
	if !status.Bin.Installed && !status.ACPProgram.Installed ||
		component != "" && !installedComponent(status, component) {
		return nil, nil
	}
	target, err := checker.UpgradeTarget(status, def.CLIExecutableEnv, env)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %w", ErrNotUninstallable, def.DisplayName, err)
	}
	steps, err := def.Install.UninstallPlan(ctx, aiproviderinstall.CurrentPlatform(), target, component, env)
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %w", ErrNotUninstallable, def.DisplayName, err)
	}
	return steps, nil
}

func (s *CacheService) UninstallBuiltinComponent(ctx context.Context, aiProviderID, component string) (*model.AIProviderInstallResult, error) {
	return s.uninstallBuiltinComponent(ctx, aiProviderID, component, nil)
}

func (s *CacheService) uninstallBuiltinComponent(ctx context.Context, aiProviderID, component string, acquire func() (func(), error)) (*model.AIProviderInstallResult, error) {
	release, err := aiproviderinstall.BeginOperation()
	if err != nil {
		return nil, err
	}
	defer release()
	endMaintenance, err := acquireInstallMaintenance(acquire)
	if err != nil {
		return nil, err
	}
	defer endMaintenance()

	steps, err := s.UninstallPlan(ctx, aiProviderID, component)
	if err != nil {
		return nil, err
	}
	def, _ := FindACPAIProviderByID(aiProviderID)
	result := &model.AIProviderInstallResult{
		AIProviderID: aiProviderID, Component: component, Steps: []model.AIProviderInstallStepResult{},
	}
	if len(steps) == 0 {
		return result, nil
	}
	for _, step := range aiproviderinstall.RunSteps(ctx, steps, s.installEnv(def)) {
		result.Steps = append(result.Steps, model.AIProviderInstallStepResult{
			Display: step.Display, Stdout: step.Stdout, Stderr: step.Stderr, ExitCode: step.ExitCode,
			TimedOut: step.TimedOut, Error: step.Error, DurationMs: step.DurationMs,
		})
	}
	recheck := (aiproviderinstall.Checker{}).Check(aiproviderinstall.Definition{Bin: def.Bin, ACPProgram: def.ACPProgram})
	result.Installed = installedComponent(recheck, component)
	if result.Installed {
		result.InstallError = fmt.Sprintf(
			"AI Provider remains installed after uninstall: bin=%q ACP program=%q",
			recheck.Bin.ResolvedPath, recheck.ACPProgram.ResolvedPath,
		)
	}
	if component != "cli" {
		s.InvalidateAIProvider(aiProviderID)
		if err := s.PersistNow(ctx); err != nil {
			logger.Warnf(ctx, "[probe] persist ACP cache after uninstall failed: AI Provider=%s err=%v", aiProviderID, err)
		}
	}
	return result, nil
}
