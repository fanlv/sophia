package environments

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os/exec"
	"path"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"golang.org/x/time/rate"
)

var (
	ErrNotFound  = errors.New("execution environment not found")
	ErrOffline   = errors.New("execution environment is offline")
	ErrInactive  = errors.New("execution environment is disabled or revoked")
	ErrPairing   = errors.New("pairing code is invalid or expired")
	ErrRateLimit = errors.New("too many pairing attempts; try again shortly")
	ErrInvalid   = errors.New("invalid execution environment configuration")
)

const (
	View           = "view"
	Execute        = "execute"
	FileRead       = "file.read"
	FileWrite      = "file.write"
	Share          = "share"
	Terminal       = "terminal"
	ProviderManage = "provider.manage"
)

const (
	iconMacMini    = "mac-mini"
	iconMacBookPro = "macbook-pro"
	iconLinux      = "linux"
)

var (
	grants               = []string{View, Execute, FileRead, FileWrite, Share, Terminal, ProviderManage}
	deviceNameSeparators = strings.NewReplacer("-", "", "_", "", " ", "")
	environmentIcons     = []string{
		"", "server-rack", "server-tower", "cloud", "virtual-machine", "database", "nas",
		"desktop", "workstation", iconMacMini, iconMacBookPro, "tablet", "phone", iconLinux,
		"router", "network", "wifi", "globe", "gateway", "cpu", "container",
	}
)

type Options struct {
	Name     *string              `json:"name,omitempty"`
	Icon     *string              `json:"icon,omitempty"`
	Disabled *bool                `json:"disabled,omitempty"`
	Roots    *[]string            `json:"roots,omitempty"`
	Grants   *map[string][]string `json:"grants,omitempty"`
}

type pairingCode struct {
	name    string
	expires time.Time
}

type peer struct {
	conn     *websocket.Conn
	sshRelay bool
	writeMu  sync.Mutex
	lastSeen atomic.Int64
}

type pendingCall struct {
	environmentID string
	operation     string
	ready         chan *websocket.Conn
}

type Service struct {
	scriptProxyEnv func(model.ProxyPurpose, model.ProxyMode) (map[string]string, error)
	repo           *repository.EnvironmentRepo
	local          model.ExecutionEnvironment
	limit          *rate.Limiter

	mu        sync.Mutex
	state     *repository.EnvironmentState
	codes     map[[32]byte]pairingCode
	peers     map[string]*peer
	pending   map[string]pendingCall
	active    map[*websocket.Conn]pendingCall
	resumable map[string]resumableCall
}

func New(version string) (*Service, error) {
	repo, err := repository.NewEnvironmentRepo()
	if err != nil {
		return nil, err
	}
	state, err := repo.Load()
	if err != nil {
		return nil, err
	}
	if state.Records == nil {
		state.Records = make(map[string]repository.EnvironmentRecord)
	}
	if state.Installation == "" {
		state.Installation = uuid.NewString()
		if err := repo.Save(state); err != nil {
			return nil, err
		}
	}
	local := environmentInfo(daemon.HostInfo(version))
	local.ID, local.Name, local.Status = model.LocalEnvironmentID, "Local", "online"
	local.DefaultIcon = localEnvironmentIcon(local)
	return &Service{repo: repo, state: state, local: local, limit: rate.NewLimiter(rate.Every(time.Second), 12),
		codes: make(map[[32]byte]pairingCode), peers: make(map[string]*peer),
		pending: make(map[string]pendingCall), active: make(map[*websocket.Conn]pendingCall), resumable: make(map[string]resumableCall)}, nil
}

func environmentInfo(host daemon.Hello) model.ExecutionEnvironment {
	return model.ExecutionEnvironment{
		Hostname: host.Hostname, OS: host.OS, Arch: host.Arch, User: host.User, Version: host.Version,
		Capabilities: []string{"files", "acp", "terminal", "providers", "shell", "skills", "metrics"},
	}
}

func defaultEnvironmentIcon(environment model.ExecutionEnvironment) string {
	if environment.OS == "linux" {
		return iconLinux
	}
	host, _, _ := strings.Cut(environment.Hostname, ".")
	for _, label := range []string{environment.Name, host} {
		name := deviceNameSeparators.Replace(strings.ToLower(label))
		switch {
		case strings.Contains(name, "macmini"), name == "mini":
			return iconMacMini
		case strings.Contains(name, "macbookpro"), strings.HasPrefix(name, "mbp"):
			return iconMacBookPro
		}
	}
	return ""
}

func localEnvironmentIcon(environment model.ExecutionEnvironment) string {
	if icon := defaultEnvironmentIcon(environment); icon != "" || environment.OS != "darwin" {
		return icon
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, "/usr/sbin/system_profiler", "SPHardwareDataType", "-json").Output()
	if err != nil {
		return ""
	}
	var profile struct {
		Hardware []struct {
			Name string `json:"machine_name"`
		} `json:"SPHardwareDataType"`
	}
	if err := json.Unmarshal(output, &profile); err != nil || len(profile.Hardware) == 0 {
		return ""
	}
	return defaultEnvironmentIcon(model.ExecutionEnvironment{Name: profile.Hardware[0].Name})
}

func validateHello(host daemon.Hello) bool {
	return host.Protocol == daemon.ProtocolVersion &&
		(host.OS == "darwin" || host.OS == "linux") &&
		(host.Arch == "amd64" || host.Arch == "arm64") &&
		strings.TrimSpace(host.Hostname) != "" && len(host.Hostname) <= 255 &&
		len(host.User) <= 255 && len(host.Version) <= 100
}

func (s *Service) Installation() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state.Installation
}

func (s *Service) List(user string, administrator, detail bool) []model.ExecutionEnvironment {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := []model.ExecutionEnvironment{s.localEnvironment()}
	for id, saved := range s.state.Records {
		if administrator || slices.Contains(saved.Grants[user], View) {
			value := s.status(id, saved.ExecutionEnvironment)
			result = append(result, value)
		}
	}
	slices.SortFunc(result[1:], func(a, b model.ExecutionEnvironment) int {
		if order := strings.Compare(a.Name, b.Name); order != 0 {
			return order
		}
		return strings.Compare(a.ID, b.ID)
	})
	if !detail {
		for i := range result {
			result[i].Roots, result[i].User = nil, ""
		}
	}
	return result
}

func (s *Service) localEnvironment() model.ExecutionEnvironment {
	value := s.local
	value.Icon = s.state.LocalIcon
	return value
}

func (s *Service) status(id string, value model.ExecutionEnvironment) model.ExecutionEnvironment {
	// Report the current server capabilities for previously paired environments.
	value.Capabilities = slices.Clone(s.local.Capabilities)
	value.DefaultIcon = defaultEnvironmentIcon(value)
	p := s.peers[id]
	if p != nil {
		value.LastSeen = p.lastSeen.Load()
		if p.sshRelay {
			value.Capabilities = append(value.Capabilities, daemon.OpSSH)
		}
	}
	if value.Status == "" {
		value.Status = "offline"
		if p != nil {
			value.Status = "online"
		}
	}
	return value
}

func (s *Service) Can(id, user, permission string, administrator bool) bool {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.state.Records[id]
	return ok && (administrator || slices.Contains(record.Grants[user], View) && slices.Contains(record.Grants[user], permission))
}

func (s *Service) Details(id string) (repository.EnvironmentRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == model.LocalEnvironmentID {
		return repository.EnvironmentRecord{ExecutionEnvironment: s.localEnvironment()}, nil
	}
	record, found := s.state.Records[id]
	if !found {
		return repository.EnvironmentRecord{}, ErrNotFound
	}
	record.ExecutionEnvironment = s.status(id, record.ExecutionEnvironment)
	record.CredentialDigest = [32]byte{}
	return record, nil
}

func (s *Service) Ready(id string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _, err := s.ready(id, "")
	return err
}

func (s *Service) ReadySSH(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _, err := s.ready(id, daemon.OpSSH)
	return err
}

func (s *Service) ready(id, operation string) (repository.EnvironmentRecord, *peer, error) {
	record, found := s.state.Records[id]
	if !found {
		return record, nil, fmt.Errorf("%w: %q", ErrNotFound, id)
	}
	if record.Status != "" {
		return record, nil, fmt.Errorf("%w: %q (%s)", ErrInactive, record.Name, record.Status)
	}
	p := s.peers[id]
	if p == nil {
		return record, nil, fmt.Errorf("%w: %q", ErrOffline, record.Name)
	}
	if operation == daemon.OpSSH && !p.sshRelay {
		return record, nil, fmt.Errorf("%w: %q does not advertise SSH relay support; check its daemon version and SSH port setting", ErrInactive, record.Name)
	}
	return record, p, nil
}

func (s *Service) saveRecord(id string, record repository.EnvironmentRecord) error {
	records := maps.Clone(s.state.Records)
	records[id] = record
	return s.saveRecords(records)
}

func (s *Service) saveRecords(records map[string]repository.EnvironmentRecord) error {
	next := *s.state
	next.Records = records
	if err := s.repo.Save(&next); err != nil {
		return err
	}
	s.state = &next
	return nil
}

func (s *Service) NewCode(name string) (string, time.Time, error) {
	name = strings.TrimSpace(name)
	if len(name) > 160 {
		return "", time.Time{}, fmt.Errorf("%w: environment name is too long", ErrInvalid)
	}
	token := randomToken()
	now := time.Now()
	expires := now.Add(time.Hour)
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, code := range s.codes {
		if !now.Before(code.expires) {
			delete(s.codes, key)
		}
	}
	if len(s.codes) >= 32 {
		return "", time.Time{}, fmt.Errorf("%w: too many outstanding pairing codes", ErrInvalid)
	}
	s.codes[sha256.Sum256([]byte(token))] = pairingCode{name: name, expires: expires}
	return token, expires, nil
}

func randomToken() string {
	var value [24]byte
	rand.Read(value[:])
	return base64.RawURLEncoding.EncodeToString(value[:])
}

func (s *Service) Pair(req daemon.PairRequest, peerIP string) (daemon.Pairing, error) {
	if !s.limit.Allow() {
		return daemon.Pairing{}, ErrRateLimit
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := sha256.Sum256([]byte(strings.TrimSpace(req.Code)))
	code, found := s.codes[key]
	if !found || !time.Now().Before(code.expires) {
		return daemon.Pairing{}, ErrPairing
	}
	if !validateHello(req.Host) {
		return daemon.Pairing{}, fmt.Errorf("%w: unsupported daemon host or protocol", ErrInvalid)
	}
	value := environmentInfo(req.Host)
	value.ID = "env-" + uuid.NewString()
	value.PeerIP = peerIP
	value.Name = code.name
	if value.Name == "" {
		value.Name = req.Host.Hostname
	}
	token := randomToken()
	if err := s.saveRecord(value.ID, repository.EnvironmentRecord{
		ExecutionEnvironment: value, CredentialDigest: sha256.Sum256([]byte(token)),
		Events: environmentEvent(nil, "paired"),
	}); err != nil {
		return daemon.Pairing{}, err
	}
	delete(s.codes, key)
	return daemon.Pairing{EnvironmentID: value.ID, Installation: s.state.Installation, Credential: token}, nil
}

func (s *Service) accepts(id, token string) bool {
	record, found := s.state.Records[id]
	digest := sha256.Sum256([]byte(token))
	return found && token != "" && record.Status != "revoked" &&
		subtle.ConstantTimeCompare(record.CredentialDigest[:], digest[:]) == 1
}

func (s *Service) Accepts(id, token string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.accepts(id, token)
}

func (s *Service) Update(id string, options Options, revoke bool) (model.ExecutionEnvironment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.updateLocked(id, options, revoke)
}

func (s *Service) Delete(id string) error {
	if model.ExecutionEnvironmentID(id) == model.LocalEnvironmentID {
		return fmt.Errorf("%w: the local execution environment cannot be deleted", ErrInvalid)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, found := s.state.Records[id]; !found {
		return nil
	}
	records := maps.Clone(s.state.Records)
	delete(records, id)
	if err := s.saveRecords(records); err != nil {
		return err
	}
	s.disconnectLocked(id)
	return nil
}

// Unpair lets a device revoke only its own credentials.
func (s *Service) Unpair(id, token string) (model.ExecutionEnvironment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.accepts(id, token) {
		return model.ExecutionEnvironment{}, ErrPairing
	}
	return s.updateLocked(id, Options{}, true)
}

func (s *Service) updateLocked(id string, options Options, revoke bool) (model.ExecutionEnvironment, error) {
	if options.Icon != nil && !slices.Contains(environmentIcons, *options.Icon) {
		return model.ExecutionEnvironment{}, fmt.Errorf("%w: unknown environment icon %q", ErrInvalid, *options.Icon)
	}
	if id == model.LocalEnvironmentID {
		if revoke || options.Name != nil || options.Roots != nil || options.Grants != nil || options.Disabled != nil {
			return model.ExecutionEnvironment{}, fmt.Errorf("%w: only the local environment icon can be edited", ErrInvalid)
		}
		if options.Icon != nil && *options.Icon != s.state.LocalIcon {
			next := *s.state
			next.LocalIcon = *options.Icon
			if err := s.repo.Save(&next); err != nil {
				return model.ExecutionEnvironment{}, err
			}
			s.state = &next
		}
		return s.localEnvironment(), nil
	}
	record, found := s.state.Records[id]
	if !found {
		return model.ExecutionEnvironment{}, ErrNotFound
	}
	if record.Status == "revoked" {
		return s.status(id, record.ExecutionEnvironment), ErrInactive
	}
	if options.Name != nil {
		name := strings.TrimSpace(*options.Name)
		if name == "" || len(name) > 160 {
			return model.ExecutionEnvironment{}, fmt.Errorf("%w: select a nonempty environment name", ErrInvalid)
		}
		record.Name = name
	}
	if options.Icon != nil {
		record.Icon = *options.Icon
	}
	previousRoots, previousState := record.Roots, record.Status
	if options.Roots != nil {
		record.Roots = make([]string, 0, len(*options.Roots))
		for _, root := range *options.Roots {
			if !path.IsAbs(root) || strings.ContainsRune(root, 0) {
				return model.ExecutionEnvironment{}, fmt.Errorf("%w: authorized root %q must be absolute", ErrInvalid, root)
			}
			record.Roots = append(record.Roots, path.Clean(root))
		}
		slices.Sort(record.Roots)
		record.Roots = slices.Compact(record.Roots)
	}
	if options.Grants != nil {
		for user, permissions := range *options.Grants {
			if strings.TrimSpace(user) == "" {
				return model.ExecutionEnvironment{}, fmt.Errorf("%w: empty user ID", ErrInvalid)
			}
			for _, permission := range permissions {
				if !slices.Contains(grants, permission) {
					return model.ExecutionEnvironment{}, fmt.Errorf("%w: unknown permission %q", ErrInvalid, permission)
				}
			}
		}
		record.Grants = *options.Grants
	}
	if options.Disabled != nil {
		if *options.Disabled {
			record.Status = "disabled"
		} else {
			record.Status = ""
		}
	}
	if revoke {
		record.Status = "revoked"
		record.CleanupJobs = nil
		record.CredentialDigest = [32]byte{}
	}
	rootsChanged := !slices.Equal(previousRoots, record.Roots)
	if previousState != record.Status {
		kind := record.Status
		if kind == "" {
			kind = "enabled"
		}
		record.Events = environmentEvent(record.Events, kind)
	}
	if rootsChanged {
		record.Events = environmentEvent(record.Events, "rootsChanged")
	}
	if err := s.saveRecord(id, record); err != nil {
		return model.ExecutionEnvironment{}, err
	}
	switch {
	case revoke:
		s.disconnectLocked(id)
	case rootsChanged:
		s.closeStreamsLocked(id, false)
	case record.Status == "disabled":
		s.closeStreamsLocked(id, true)
	}
	return s.status(id, record.ExecutionEnvironment), nil
}

func (s *Service) closeStreamsLocked(id string, terminalsOnly bool) {
	for conn, pending := range s.active {
		if pending.environmentID == id && (!terminalsOnly || pending.operation == daemon.OpTerminal || pending.operation == daemon.OpSSH) {
			_ = conn.Close()
			delete(s.active, conn)
		}
	}
	if terminalsOnly {
		return
	}
	for key, resumed := range s.resumable {
		if resumed.environmentID == id {
			delete(s.resumable, key)
			go resumed.stream.Close()
		}
	}
}

func (s *Service) disconnectLocked(id string) {
	s.closeStreamsLocked(id, false)
	for requestID, call := range s.pending {
		if call.environmentID == id {
			delete(s.pending, requestID)
			close(call.ready)
		}
	}
	if peer := s.peers[id]; peer != nil {
		delete(s.peers, id)
		_ = peer.conn.Close()
	}
}

func environmentEvent(events []model.ExecutionEnvironmentEvent, kind string) []model.ExecutionEnvironmentEvent {
	const limit = 40
	if len(events) >= limit {
		events = events[len(events)-limit+1:]
	}
	return append(slices.Clone(events), model.ExecutionEnvironmentEvent{At: time.Now().UnixMilli(), Kind: kind})
}

func (s *Service) Serve(ctx context.Context, id, token, peerIP string, conn *websocket.Conn) error {
	defer conn.Close()
	conn.SetReadLimit(daemon.ControlLimit)
	_ = conn.SetReadDeadline(time.Now().Add(daemon.WriteTimeout))
	var host daemon.Hello
	if err := conn.ReadJSON(&host); err != nil {
		return err
	}
	if !validateHello(host) {
		return fmt.Errorf("%w: unsupported daemon host or protocol", ErrInvalid)
	}
	p := &peer{conn: conn, sshRelay: host.SSHRelay}
	p.lastSeen.Store(time.Now().UnixMilli())
	s.mu.Lock()
	if !s.accepts(id, token) {
		s.mu.Unlock()
		return ErrPairing
	}
	record := s.state.Records[id]
	record.Hostname, record.OS, record.Arch, record.User, record.Version = host.Hostname, host.OS, host.Arch, host.User, host.Version
	if peerIP != "" {
		record.PeerIP = peerIP
	}
	record.LastSeen = p.lastSeen.Load()
	record.Events = environmentEvent(record.Events, "connected")
	if err := s.saveRecord(id, record); err != nil {
		s.mu.Unlock()
		return err
	}
	if previous := s.peers[id]; previous != nil {
		_ = previous.conn.Close()
	}
	s.peers[id] = p
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.peers[id] == p {
			delete(s.peers, id)
			record := s.state.Records[id]
			record.LastSeen = p.lastSeen.Load()
			record.Events = environmentEvent(record.Events, "disconnected")
			if err := s.saveRecord(id, record); err != nil {
				logger.Warnf(ctx, "execution environment %s last seen: %v", id, err)
			}
		}
	}()

	conn.SetPongHandler(func(string) error {
		p.lastSeen.Store(time.Now().UnixMilli())
		return conn.SetReadDeadline(time.Now().Add(3 * daemon.Heartbeat))
	})
	_ = conn.SetReadDeadline(time.Now().Add(3 * daemon.Heartbeat))
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	done := make(chan struct{})
	defer close(done)
	go func() {
		ticker := time.NewTicker(daemon.Heartbeat)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(daemon.WriteTimeout)); err != nil {
					_ = conn.Close()
					return
				}
			}
		}
	}()
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return err
		}
	}
}

func (s *Service) AcceptStream(id, token, requestID string, conn *websocket.Conn) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.accepts(id, token) {
		return false
	}
	if active, ok := s.resumable[requestID]; ok {
		return active.environmentID == id && active.stream.Attach(conn)
	}
	call, ok := s.pending[requestID]
	if !ok || call.environmentID != id || s.state.Records[id].Status != "" {
		return false
	}
	delete(s.pending, requestID)
	s.active[conn] = call
	call.ready <- conn
	return true
}

func (s *Service) Open(ctx context.Context, id string, request daemon.Request, value any) (*daemon.Stream, error) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	s.mu.Lock()
	record, p, err := s.ready(id, request.Operation)
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	if len(s.pending)+len(s.active)+len(s.resumable) >= 192 {
		s.mu.Unlock()
		return nil, fmt.Errorf("execution environment connection limit reached")
	}
	request.ID = uuid.NewString()
	request.Roots = record.Roots
	call := pendingCall{environmentID: id, operation: request.Operation, ready: make(chan *websocket.Conn, 1)}
	s.pending[request.ID] = call
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.pending, request.ID)
		select {
		case conn := <-call.ready:
			if conn != nil {
				delete(s.active, conn)
				_ = conn.Close()
			}
		default:
		}
	}()
	data, err := json.Marshal(request)
	if err != nil {
		return nil, fmt.Errorf("encode %s request: %w", request.Operation, err)
	}
	if len(data) > daemon.ControlLimit {
		return nil, fmt.Errorf("environment %q %s: daemon request exceeds the %d-byte message limit (%d bytes)", record.Name, request.Operation, daemon.ControlLimit, len(data))
	}
	p.writeMu.Lock()
	_ = p.conn.SetWriteDeadline(time.Now().Add(daemon.WriteTimeout))
	err = p.conn.WriteMessage(websocket.TextMessage, data)
	p.writeMu.Unlock()
	if err != nil {
		_ = p.conn.Close()
		return nil, fmt.Errorf("%w: %q: %v", ErrOffline, record.Name, err)
	}
	var conn *websocket.Conn
	select {
	case conn = <-call.ready:
		if conn == nil {
			return nil, fmt.Errorf("%w: %q", ErrInactive, record.Name)
		}
	case <-ctx.Done():
		return nil, fmt.Errorf("environment %q %s: %w", record.Name, request.Operation, ctx.Err())
	}
	stream := &daemon.Stream{Conn: conn, RequestID: request.ID, OnClose: func() {
		s.mu.Lock()
		delete(s.active, conn)
		s.mu.Unlock()
	}}
	deadline, _ := ctx.Deadline()
	_ = conn.SetReadDeadline(deadline)
	conn.SetReadLimit(daemon.ControlLimit)
	var reply daemon.Reply
	if err := conn.ReadJSON(&reply); err != nil {
		_ = stream.Close()
		return nil, fmt.Errorf("environment %q %s: %w", record.Name, request.Operation, err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	if replyErr := reply.Err(); replyErr != nil {
		_ = stream.Close()
		return nil, fmt.Errorf("environment %q %s: %w", record.Name, request.Operation, replyErr)
	}
	if value != nil {
		if err := json.Unmarshal(reply.Data, value); err != nil {
			_ = stream.Close()
			return nil, fmt.Errorf("decode %s result from %q: %w", request.Operation, record.Name, err)
		}
	}
	return stream, nil
}

func (s *Service) Call(ctx context.Context, id string, req daemon.Request, value any) error {
	stream, err := s.Open(ctx, id, req, value)
	if err != nil {
		return err
	}
	_ = stream.Close()
	return nil
}

func (s *Service) ValidateDirectory(ctx context.Context, id, directory string) error {
	var info daemon.FileInfo
	if err := s.Call(ctx, id, daemon.Request{Operation: daemon.OpStat, Path: directory}, &info); err != nil {
		return err
	}
	if !info.Dir {
		return fmt.Errorf("working directory %q is not a directory", directory)
	}
	return nil
}

func (s *Service) ResolveDirectory(ctx context.Context, id, directory string, template bool) (string, error) {
	if !template {
		return directory, s.ValidateDirectory(ctx, id, directory)
	}
	var resolved string
	err := s.Call(ctx, id, daemon.Request{Operation: daemon.OpResolveWorkdir, Path: directory}, &resolved)
	return resolved, err
}

func (s *Service) RememberDirectory(id, dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, _, err := s.ready(id, "")
	if err != nil {
		return err
	}
	previous := slices.DeleteFunc(slices.Clone(record.RecentDirs), func(value string) bool { return value == dir })
	record.RecentDirs = append([]string{dir}, previous[:min(len(previous), 19)]...)
	return s.saveRecord(id, record)
}
