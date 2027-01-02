package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/fanlv/sophia/backend/services/aiprovider/catalog"
	"github.com/fanlv/sophia/backend/services/aiprovider/install"
	"github.com/fanlv/sophia/backend/services/aiproviderproxy"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/gorilla/websocket"
)

func (r Runner) manageProxy(ctx context.Context, req Request, conn *websocket.Conn) error {
	if r.providersState == nil || r.providersState.proxy == nil {
		return WriteReply(conn, nil, fmt.Errorf("managed proxy is unavailable"))
	}
	proxy := r.providersState.proxy
	var err error
	switch req.Query {
	case "routing", "save-routing":
		routes, err := r.providersState.proxyRouting(ctx, req)
		return WriteReply(conn, routes, err)
	case "status":
	case "start":
		var action aiproviderproxy.Action
		if err := json.Unmarshal(req.Data, &action); err != nil {
			return WriteReply(conn, nil, fmt.Errorf("invalid proxy operation request body"))
		}
		err = proxy.Start(action)
	case "delete":
		err = proxy.Delete(req.Path)
	default:
		err = fmt.Errorf("unknown managed proxy operation %q", req.Query)
	}
	if errors.Is(err, aiproviderproxy.ErrBusy) {
		err = fmt.Errorf("%w: %v", ErrFileConflict, err)
	}
	return WriteReply(conn, proxy.Status(), err)
}

func (s *providerState) proxyRouting(ctx context.Context, req Request) ([]model.ProxyRoute, error) {
	provider := req.Provider
	var inherited func(model.ProxyPurpose) map[string]string
	if provider != "" {
		if _, ok := catalog.FindBuiltinByID(provider); !ok {
			return nil, invalidProviderRequest(fmt.Errorf("AI Provider %q is unavailable", provider))
		}
		inherited = func(purpose model.ProxyPurpose) map[string]string {
			if purpose == model.ProxyRelease {
				return install.ReleaseEnv(s.environment, s.proxy.Summary)(provider)
			}
			return s.environment(provider)
		}
	}
	if req.Query == "save-routing" {
		var input model.ProxyRoutingRequest
		if err := json.Unmarshal(req.Data, &input); err != nil {
			return nil, invalidProviderRequest(err)
		}
		if input.Mode == "" || !input.Mode.Valid() {
			return nil, invalidProviderRequest(errors.New("proxy mode must be inherit, sophia, or direct"))
		}
		if provider != "" && input.Purpose == model.ProxyModel {
			release, err := s.beginMaintenance(ctx, provider, false)
			if err != nil {
				return nil, err
			}
			defer release()
		}
		changed, err := s.proxy.SetRoute(provider, false, input)
		if err != nil {
			return nil, invalidProviderRequest(err)
		}
		if changed {
			switch input.Purpose {
			case model.ProxyModel:
				s.invalidate(provider)
			case model.ProxyRelease:
				s.versions.Invalidate()
			}
		}
	}
	return s.proxy.Routing(provider, false, inherited), nil
}
