package probe

import (
	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	aiproviderinstall "github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/types/model"
)

// ProjectCatalogStatus adds installation and validation state on the host that runs the Provider.
func ProjectCatalogStatus(item *model.AIProviderCatalogItem, envVersion int64) {
	checker := aiproviderinstall.Checker{}
	status := checker.Check(aiproviderinstall.Definition{
		Bin:        item.Definition.Bin,
		ACPProgram: item.Definition.ACPProgram,
	})
	item.Installed = status.Installed
	if item.AIProviderID == "agy" {
		item.CLIInstalled = &status.Bin.Installed
		item.RuntimeInstalled = &status.ACPProgram.Installed
	}
	if item.Source == model.AIProviderCatalogSourceBuiltin {
		if builtin, ok := catalog.FindBuiltinByID(item.AIProviderID); ok {
			item.CurrentRevision = catalog.BindingForBuiltin(builtin).Revision
		}
	}
	validation, matched := CachedAIProviderValidation(
		item.AIProviderID,
		item.CurrentRevision,
		envVersion,
	)
	if status.Installed && validation.RefreshedAt > 0 {
		if validation.Success {
			item.LastValidationStatus = "available"
		} else {
			item.LastValidationStatus = validation.Availability()
			item.LastValidationError = validation.Error
		}
		item.LastValidationAt = validation.RefreshedAt
	}
	switch {
	case item.Deprecated:
		item.Availability = "deprecated"
	case item.Lifecycle == model.AIProviderLifecycleDeleting:
		item.Availability = "deleting"
	case item.Lifecycle == model.AIProviderLifecycleDeleted:
		item.Availability = "deleted"
	case !status.Installed:
		item.Availability = "not_installed"
		// A missing executable is the ordinary not-installed state shown by
		// AI Provider management, not a validation failure. Preserve diagnostics
		// for malformed paths and other actionable installation problems.
		if !status.MissingExecutables {
			item.AvailabilityError = status.Error
		}
	default:
		switch {
		case !matched:
			item.Availability = "pending_validation"
		case validation.Refreshing && validation.RefreshedAt == 0:
			item.Availability = "validating"
		case validation.Success:
			item.Availability = "available"
		default:
			item.Availability = validation.Availability()
			item.AvailabilityError = validation.Error
		}
		item.Refreshing = validation.Refreshing
	}
}
