package aiproviderproxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var ErrBusy = errors.New("another proxy operation is in progress")

const proxyOperationTimeout = 20 * time.Minute

type Action struct {
	Kind           string `json:"kind"`
	Name           string `json:"name"`
	URL            string `json:"url"`
	SubscriptionID string `json:"subscription_id"`
	NodeID         string `json:"node_id"`
}

type Service struct {
	ctx             context.Context
	repo            repository.AIProviderProxyRepo
	restoreRequests chan struct{}

	mu              sync.Mutex
	state           repository.AIProviderProxyState
	initError       error
	runtimeError    string
	operation       *model.AIProviderProxyOperation
	release         coreRelease
	listener        net.Listener
	core            *coreProcess
	externalProxy   *url.URL
	draining        bool
	connectionCount int
	idle            chan struct{}
}

func New(ctx context.Context, serve bool) *Service {
	repo, err := repository.NewAIProviderProxyRepo()
	return newService(ctx, repo, err, serve, serve)
}

// NewAt starts a managed proxy using only the state in dir.
func NewAt(ctx context.Context, dir string) *Service {
	return newService(ctx, repository.AIProviderProxyRepo{Dir: dir}, nil, true, false)
}

func newService(ctx context.Context, repo repository.AIProviderProxyRepo, err error, serve, migrateLegacy bool) *Service {
	s := &Service{ctx: ctx, repo: repo, initError: err}
	if s.initError == nil {
		s.state, s.initError = s.repo.Load(migrateLegacy)
	}
	if s.initError != nil || !serve {
		return s
	}
	s.restoreRequests = make(chan struct{}, 1)
	s.mu.Lock()
	if s.state.ExternalEnabled {
		var err error
		s.externalProxy, err = parseExternalProxy(s.state.ExternalAddress)
		if err != nil {
			s.runtimeError = err.Error()
		}
	}
	if s.state.Port > 0 || s.externalProxy != nil {
		_, err := s.listenLocked()
		if err != nil {
			s.runtimeError = err.Error()
		}
	}
	s.mu.Unlock()
	if s.state.Enabled && !s.state.ExternalEnabled {
		s.requestRestore()
	}
	go s.restoreLoop()
	context.AfterFunc(ctx, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.listener != nil {
			_ = s.listener.Close()
			s.listener = nil
		}
	})
	return s
}

func (s *Service) Summary() model.AIProviderProxySummary {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.summaryLocked()
}

func (s *Service) summaryLocked() model.AIProviderProxySummary {
	if !s.state.ExternalEnabled {
		return s.mihomoSummaryLocked()
	}
	summary := model.AIProviderProxySummary{Status: "ready", Enabled: true, Error: s.runtimeError}
	if s.externalProxy == nil || s.listener == nil || s.runtimeError != "" {
		summary.Status = "error"
	} else {
		summary.Address = "http://" + s.listener.Addr().String()
	}
	return summary
}

func (s *Service) mihomoSummaryLocked() model.AIProviderProxySummary {
	summary := model.AIProviderProxySummary{Status: "disabled", Enabled: s.state.Enabled}
	if !s.state.ExternalEnabled {
		summary.Error = s.runtimeError
	}
	if s.state.Port != 0 {
		summary.Address = fmt.Sprintf("http://127.0.0.1:%d", s.state.Port)
	}
	if s.state.Selection != nil {
		summary.NodeName = s.state.Selection.Node.Name
	}
	switch {
	case s.initError != nil:
		summary.Status, summary.Error = "error", s.initError.Error()
	case s.draining:
		summary.Status = "maintenance"
	case summary.Error != "":
		summary.Status = "error"
	case s.core != nil:
		summary.Status = "ready"
	case s.state.Enabled:
		summary.Status = "starting"
	case s.state.Version == "":
		summary.Status = "uninstalled"
	}
	return summary
}

func (s *Service) EnvAddress() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener == nil {
		// Keep an opted-in AI Provider from falling back to a direct connection or
		// connecting to another process that took the saved port.
		return "http://127.0.0.1:0"
	}
	return "http://" + s.listener.Addr().String()
}

func (s *Service) Status() model.AIProviderProxyStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	external := &model.AIProviderExternalProxyStatus{Address: s.state.ExternalAddress, Enabled: s.state.ExternalEnabled}
	if external.Enabled {
		external.Error = s.runtimeError
	}
	status := model.AIProviderProxyStatus{
		AIProviderProxySummary: s.mihomoSummaryLocked(), ExternalProxy: external, Version: s.state.Version,
		Subscriptions: make([]model.AIProviderProxySubscriptionStatus, 0, len(s.state.Subscriptions)),
	}
	if versionPatch(s.release.version) > versionPatch(s.state.Version) {
		status.AvailableVersion = s.release.version
	}
	if s.operation != nil {
		operation := *s.operation
		status.Operation = &operation
	}
	selected := s.state.Selection
	if selected != nil {
		_, node := s.findNodeLocked(selected.Node.ID)
		status.SelectionOutdated = node == nil || node.Revision != selected.Node.Revision
	}
	for _, subscription := range s.state.Subscriptions {
		row := model.AIProviderProxySubscriptionStatus{
			ID: subscription.ID, Name: subscription.Name, UpdatedAt: subscription.UpdatedAt,
			Quota:  subscription.Quota,
			Issues: subscription.Issues, Changes: subscription.Changes, Error: subscription.Error,
			Nodes: make([]model.AIProviderProxyNodeStatus, 0, len(subscription.Nodes)),
		}
		for _, node := range subscription.Nodes {
			row.Nodes = append(row.Nodes, model.AIProviderProxyNodeStatus{
				ID: node.ID, Name: node.Name, Protocol: stringField(node.Options, "type"), Test: node.Test,
				Selected: selected != nil && selected.Node.ID == node.ID && node.Revision == selected.Node.Revision,
			})
		}
		status.Subscriptions = append(status.Subscriptions, row)
	}
	return status
}

func (s *Service) Start(action Action) error {
	switch action.Kind {
	case "add":
		action.Name = displayName(action.Name)
		if action.Name == "" {
			return errors.New("subscription name is required")
		}
		source, err := subscriptionURL(action.URL)
		if err != nil {
			return err
		}
		action.URL = source.String()
	case "select":
		if action.NodeID == "" {
			return errors.New("node ID is required")
		}
	case "set-external":
		if _, err := parseExternalProxy(action.URL); err != nil {
			return err
		}
	case "install", "check-update", "update", "uninstall", "refresh", "test", "start", "stop", "stop-external":
	default:
		return errors.New("unknown proxy operation")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.initError != nil {
		return s.initError
	}
	if err := s.ctx.Err(); err != nil {
		return err
	}
	if s.operationRunningLocked() {
		return ErrBusy
	}
	s.beginOperationLocked(action.Kind)
	go s.runOperation(action, false)
	return nil
}

func (s *Service) beginOperationLocked(kind string) {
	s.operation = &model.AIProviderProxyOperation{ID: uuid.NewString(), Kind: kind, Phase: "working"}
}

func (s *Service) runOperation(action Action, restoring bool) error {
	ctx, cancel := context.WithTimeout(s.ctx, proxyOperationTimeout)
	defer cancel()
	var err error
	if restoring {
		s.mu.Lock()
		_, err = s.listenLocked()
		s.mu.Unlock()
	}
	if err == nil {
		err = s.run(ctx, action)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.operation.Phase = "done"
	if err != nil {
		s.operation.Phase, s.operation.Error = "failed", err.Error()
		if restoring && s.state.Enabled && s.core == nil {
			s.runtimeError = err.Error()
		}
	}
	return err
}

func (s *Service) operationRunningLocked() bool {
	return s.operation != nil && s.operation.Phase != "done" && s.operation.Phase != "failed"
}

func (s *Service) progress(phase string, completed, total int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.operation.Phase, s.operation.Completed, s.operation.Total = phase, completed, total
}

func (s *Service) run(ctx context.Context, action Action) error {
	switch action.Kind {
	case "add":
		return s.add(ctx, action)
	case "refresh":
		return s.refresh(ctx, action.SubscriptionID)
	case "test":
		return s.test(ctx, action)
	case "start":
		return s.selectNode(ctx, "")
	case "select":
		return s.selectNode(ctx, action.NodeID)
	case "stop":
		return s.stop()
	case "set-external":
		return s.setExternalProxy(ctx, action.URL)
	case "stop-external":
		return s.stopExternalProxy()
	case "check-update":
		return s.checkUpdate(ctx)
	case "install", "update":
		return s.install(ctx, action.Kind == "update")
	case "uninstall":
		return s.uninstall(ctx)
	default:
		return errors.New("unknown proxy operation")
	}
}

func (s *Service) saveLocked(next repository.AIProviderProxyState) error {
	if err := s.repo.Save(next); err != nil {
		return err
	}
	s.state = next
	return nil
}

func (s *Service) Delete(subID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.initError != nil {
		return s.initError
	}
	index := s.subscriptionIndexLocked(subID)
	if index < 0 {
		return errors.New("subscription does not exist")
	}
	next := s.state
	if next.Selection != nil && next.Selection.SubscriptionID == subID {
		if next.Enabled {
			return errors.New("switch nodes or stop the proxy before deleting its current subscription")
		}
		next.Selection = nil
	}
	next.Subscriptions = slices.Delete(slices.Clone(next.Subscriptions), index, index+1)
	return s.saveLocked(next)
}

func (s *Service) subscriptionIndexLocked(id string) int {
	return slices.IndexFunc(s.state.Subscriptions, func(subscription repository.AIProviderProxySubscription) bool {
		return subscription.ID == id
	})
}

func (s *Service) findNodeLocked(id string) (string, *repository.AIProviderProxyNode) {
	for _, subscription := range s.state.Subscriptions {
		for _, node := range subscription.Nodes {
			if node.ID == id {
				return subscription.ID, &node
			}
		}
	}
	return "", nil
}

func (s *Service) listenLocked() (int, error) {
	if s.listener != nil {
		return s.listener.Addr().(*net.TCPAddr).Port, nil
	}
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	port := s.state.Port
	if port == 0 {
		port = preferredPort
	}
	listener, err := bindLoopback(port)
	if err != nil && s.state.Port == 0 {
		listener, err = bindLoopback(0)
	}
	if err != nil {
		return 0, fmt.Errorf("bind proxy address 127.0.0.1:%d: %w", port, err)
	}
	s.listener = listener
	go s.accept(listener)
	return listener.Addr().(*net.TCPAddr).Port, nil
}

func (s *Service) accept(listener net.Listener) {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		go s.serve(conn)
	}
}

func (s *Service) serve(conn net.Conn) {
	defer conn.Close()
	s.mu.Lock()
	if s.externalProxy != nil {
		proxy, port := s.externalProxy, conn.LocalAddr().(*net.TCPAddr).Port
		s.mu.Unlock()
		bridgeTCP(conn, func() (net.Conn, error) { return dialExternalProxy(s.ctx, proxy, port) })
		return
	}
	core := s.core
	if core == nil || s.draining {
		s.mu.Unlock()
		writeUnavailable(conn)
		return
	}
	if s.connectionCount == 0 {
		s.idle = make(chan struct{})
	}
	s.connectionCount++
	core.connections++
	s.mu.Unlock()

	bridgeTCP(conn, func() (net.Conn, error) { return net.DialTimeout("tcp4", core.address, 3*time.Second) })

	s.mu.Lock()
	defer s.mu.Unlock()
	core.connections--
	s.connectionCount--
	if s.connectionCount == 0 {
		close(s.idle)
	}
	if core.retired && core.connections == 0 {
		core.stop()
	}
}

func (s *Service) swapLocked(core *coreProcess) {
	if previous := s.core; previous != nil {
		previous.retired = true
		if previous.connections == 0 {
			previous.stop()
		}
	}
	s.core = core
	s.runtimeError = ""
	if core != nil {
		go s.watchCore(core)
	}
}

func (s *Service) watchCore(core *coreProcess) {
	<-core.done
	s.mu.Lock()
	if s.core != core || s.ctx.Err() != nil {
		s.mu.Unlock()
		return
	}
	s.core = nil
	s.runtimeError = fmt.Sprintf("Mihomo stopped unexpectedly: %v", core.exitError)
	s.mu.Unlock()
	s.requestRestore()
}

func (s *Service) requestRestore() {
	select {
	case s.restoreRequests <- struct{}{}:
	default:
	}
}

func (s *Service) restoreLoop() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.restoreRequests:
			s.restore()
		}
	}
}

func (s *Service) restore() {
	action := Action{Kind: "start"}
	retryDelay := time.Second
	lastError := ""
	for {
		s.mu.Lock()
		if s.ctx.Err() != nil || !s.state.Enabled || s.state.ExternalEnabled || s.core != nil {
			s.mu.Unlock()
			return
		}
		busy := s.operationRunningLocked()
		if !busy {
			s.beginOperationLocked(action.Kind)
		}
		s.mu.Unlock()

		wait := time.Second
		if !busy {
			err := s.runOperation(action, true)
			if err == nil || s.ctx.Err() != nil {
				return
			}
			if detail := err.Error(); detail != lastError {
				logger.Warnf(s.ctx, "[AI Provider.proxy] restore Mihomo failed: %v", err)
				lastError = detail
			}
			wait = retryDelay
			retryDelay = min(retryDelay*2, 30*time.Second)
		}
		timer := time.NewTimer(wait)
		select {
		case <-s.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *Service) startProcess(ctx context.Context, version string, node *repository.AIProviderProxyNode) (*coreProcess, error) {
	if versionPatch(version) < versionPatch(minimumVersion) {
		return nil, errors.New("install a supported version of Mihomo before testing or starting the proxy")
	}
	root := filepath.Join(s.repo.Dir, "core")
	binary := filepath.Join(s.repo.Dir, "bin", version, "mihomo")
	return startCore(ctx, s.ctx, root, binary, node)
}

func (s *Service) selectNode(ctx context.Context, nodeID string) error {
	s.mu.Lock()
	selection := s.state.Selection
	version := s.state.Version
	if nodeID != "" {
		sub, node := s.findNodeLocked(nodeID)
		selection = nil
		if node != nil {
			selection = &repository.AIProviderProxySelection{SubscriptionID: sub, Node: *node}
		}
	}
	s.mu.Unlock()
	if selection == nil {
		return errors.New("choose a node before starting the proxy")
	}
	core, err := s.startProcess(ctx, version, &selection.Node)
	if err != nil {
		return err
	}
	delay, probeErr := probeCore(ctx, core)
	result := makeTest(delay, probeErr)
	if probeErr != nil {
		core.close()
		s.recordTest(selection.SubscriptionID, selection.Node, result)
		s.mu.Lock()
		saveErr := s.repo.Save(s.state)
		s.mu.Unlock()
		return errors.Join(probeErr, saveErr)
	}
	s.recordTest(selection.SubscriptionID, selection.Node, result)

	s.mu.Lock()
	defer s.mu.Unlock()
	if nodeID != "" {
		_, node := s.findNodeLocked(nodeID)
		if node == nil || node.Revision != selection.Node.Revision {
			core.stop()
			return errors.New("selected node changed during verification")
		}
	} else if s.state.Selection != selection {
		core.stop()
		return errors.New("saved node changed during verification")
	}
	alreadyListening := s.listener != nil
	port, err := s.listenLocked()
	if err != nil {
		core.stop()
		s.runtimeError = err.Error()
		return err
	}
	next := s.state
	next.Port, next.Enabled, next.Selection = port, true, selection
	next.ExternalEnabled = false
	if err := s.saveLocked(next); err != nil {
		core.stop()
		if !alreadyListening {
			_ = s.listener.Close()
			s.listener = nil
		}
		return err
	}
	s.externalProxy = nil
	s.swapLocked(core)
	return nil
}

func (s *Service) stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.ExternalEnabled {
		return nil
	}
	next := s.state
	next.Enabled = false
	if err := s.saveLocked(next); err != nil {
		return err
	}
	s.swapLocked(nil)
	return nil
}

func (s *Service) drain(ctx context.Context) error {
	s.mu.Lock()
	s.draining = true
	idle := s.idle
	s.mu.Unlock()
	if idle == nil {
		return nil
	}
	s.progress("draining", 0, 0)
	select {
	case <-idle:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("wait for proxy connections to finish: %w", ctx.Err())
	}
}

func (s *Service) resume() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.draining = false
}

func (s *Service) checkUpdate(ctx context.Context) error {
	release, err := latestRelease(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.release = release
	return nil
}

func (s *Service) install(ctx context.Context, update bool) error {
	s.mu.Lock()
	current := s.state.Version
	release := s.release
	s.mu.Unlock()
	if !update && current != "" {
		return nil
	}
	if update && current == "" {
		return errors.New("install Mihomo before updating it")
	}
	var err error
	if !update {
		release, err = initialRelease()
	} else if release.version == "" {
		release, err = latestRelease(ctx)
	}
	if err != nil {
		return err
	}
	if versionPatch(release.version) <= versionPatch(current) {
		return nil
	}
	s.progress("downloading", 0, 0)
	binary, err := installBinary(ctx, filepath.Join(s.repo.Dir, "bin"), release)
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = os.RemoveAll(filepath.Dir(binary))
		}
	}()
	s.progress("verifying", 0, 0)
	s.mu.Lock()
	enabled, selection := s.state.Enabled, s.state.Selection
	s.mu.Unlock()
	var node *repository.AIProviderProxyNode
	if enabled && selection != nil {
		node = &selection.Node
	}
	candidate, err := s.startProcess(ctx, release.version, node)
	if err != nil {
		return err
	}
	defer func() {
		if !committed || !enabled {
			candidate.close()
		}
	}()
	if enabled {
		if _, err := probeCore(ctx, candidate); err != nil {
			return fmt.Errorf("verify proxy with updated Mihomo: %w", err)
		}
	}
	defer s.resume()
	if err := s.drain(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	next := s.state
	next.Version = release.version
	if enabled {
		_, err = s.listenLocked()
	}
	if err == nil {
		err = s.saveLocked(next)
	}
	if err == nil {
		committed = true
		s.release = release
		if enabled {
			s.swapLocked(candidate)
		}
	}
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if versionPatch(current) >= versionPatch(minimumVersion) {
		if err := os.RemoveAll(filepath.Join(s.repo.Dir, "bin", current)); err != nil {
			logger.Warnf(s.ctx, "remove prior managed Mihomo release: %v", err)
		}
	}
	return nil
}

func (s *Service) uninstall(ctx context.Context) error {
	defer s.resume()
	if err := s.drain(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	next := s.state
	next.Version, next.Enabled = "", false
	err := s.saveLocked(next)
	core := s.core
	if err == nil && !next.ExternalEnabled {
		s.swapLocked(nil)
	}
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if core != nil {
		<-core.done
	}
	if err := os.RemoveAll(filepath.Join(s.repo.Dir, "bin")); err != nil {
		return fmt.Errorf("remove managed Mihomo installation: %w", err)
	}
	return nil
}
