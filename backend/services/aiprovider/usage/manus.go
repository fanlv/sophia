package usage

import (
	"context"
	"sync"

	"github.com/fanlv/sophia/backend/types/model"
)

// ManusInternalCostProvider supplies the saved Manus session JWT's personal
// spend summary from accounts.Service.
type ManusInternalCostProvider interface {
	HasManusSessionJWT() bool
	ManusInternalCost(ctx context.Context) (*model.ManusUsage, error)
}

// ManusUsage returns the manus-acp CLI version plus the current user's
// today/week/month USD spend from Manus's GetInternalCostSummary endpoint,
// authenticated solely with the saved Manus session JWT. Returns (nil, nil)
// when no session JWT is configured so the composer usage view stays opt-in.
func (s *serviceImpl) ManusUsage(ctx context.Context) (*model.ManusUsage, error) {
	if s.manusCost == nil || !s.manusCost.HasManusSessionJWT() {
		return nil, nil
	}
	env := s.effectiveACPEnv("manus")
	var (
		u       *model.ManusUsage
		costErr error
		version string
		wg      sync.WaitGroup
	)
	wg.Go(func() { u, costErr = s.manusCost.ManusInternalCost(ctx) })
	wg.Go(func() { version = binVersion(ctx, "manus-acp", env) })
	wg.Wait()
	if costErr != nil {
		return nil, costErr
	}
	if u == nil {
		return nil, nil
	}
	u.Version = version
	return u, nil
}
