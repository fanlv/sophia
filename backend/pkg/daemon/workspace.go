package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/workdir"
	"github.com/fanlv/sophia/backend/services/agent"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

type FileInfo struct {
	Path     string    `json:"path"`
	RealPath string    `json:"realPath,omitempty"`
	Name     string    `json:"name"`
	Dir      bool      `json:"dir"`
	Size     int64     `json:"size"`
	ModTime  time.Time `json:"modTime"`
	Version  string    `json:"version,omitempty"`
}

type Listing struct {
	Code      int        `json:"code"`
	Current   string     `json:"current"`
	Parent    string     `json:"parent"`
	Dirs      []string   `json:"dirs"`
	Files     []FileInfo `json:"files"`
	Truncated bool       `json:"truncated,omitempty"`
}

// ListRegularEntries leaves symbolic links out of a directory listing.
const ListRegularEntries = "regular-entries"

const ListDirectoriesOnly = "directories-only"

type SearchResult struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Dir  string `json:"dir"`
}

type workspace struct {
	root     *os.Root
	base     string
	rel      string
	stateDir string
}

func relativePath(root, name string) (string, bool) {
	rel, err := filepath.Rel(root, name)
	return rel, err == nil && filepath.IsLocal(rel)
}

func openWorkspace(roots []string, name, stateDir string) (*workspace, error) {
	if name == "" && len(roots) != 0 {
		name = roots[0]
	}
	if !filepath.IsAbs(name) {
		return nil, fmt.Errorf("path %q must be absolute", name)
	}
	clean := filepath.Clean(name)
	if stateDir != "" {
		if _, private := relativePath(stateDir, clean); private {
			return nil, fmt.Errorf("%w: protected path %q", ErrPathPermission, name)
		}
		if real, err := filepath.EvalSymlinks(stateDir); err == nil {
			stateDir = real
		}
	}
	for _, allowed := range roots {
		rel, within := relativePath(allowed, clean)
		if !within {
			continue
		}
		base, err := filepath.EvalSymlinks(allowed)
		if err != nil {
			return nil, err
		}
		target := filepath.Join(base, rel)
		// Resolve the ancestor for a new file or directory before checking
		// protected state. os.Root separately enforces containment during I/O.
		parent, err := filepath.EvalSymlinks(target)
		if errors.Is(err, fs.ErrNotExist) {
			parent, err = filepath.EvalSymlinks(filepath.Dir(target))
		}
		if err != nil {
			return nil, err
		}
		if _, private := relativePath(stateDir, parent); stateDir != "" && private {
			return nil, fmt.Errorf("%w: protected path %q", ErrPathPermission, name)
		}
		root, err := os.OpenRoot(base)
		if err != nil {
			return nil, err
		}
		return &workspace{root: root, base: filepath.Clean(allowed), rel: rel, stateDir: stateDir}, nil
	}
	return nil, fmt.Errorf("%w: %q", ErrPathPermission, name)
}

func (w *workspace) directory() (string, error) {
	stat, err := w.root.Stat(w.rel)
	if err != nil {
		return "", err
	}
	if !stat.IsDir() {
		return "", fmt.Errorf("%q is not a directory", filepath.Join(w.base, w.rel))
	}
	return filepath.Join(w.root.Name(), w.rel), nil
}

func fileInfo(path string, stat fs.FileInfo) FileInfo {
	return FileInfo{Path: path, Name: stat.Name(), Dir: stat.IsDir(), Size: stat.Size(),
		ModTime: stat.ModTime(), Version: fmt.Sprintf("%d-%d", stat.ModTime().UnixNano(), stat.Size())}
}

func (w *workspace) hidden(rel string) bool {
	if w.stateDir == "" {
		return false
	}
	path := filepath.Join(w.root.Name(), rel)
	if real, err := filepath.EvalSymlinks(path); err == nil {
		path = real
	}
	_, private := relativePath(w.stateDir, path)
	return private
}

func (w *workspace) list(regularEntries, directoriesOnly bool) (Listing, error) {
	list := Listing{Current: filepath.Join(w.base, w.rel), Dirs: []string{}, Files: []FileInfo{}}
	entries, err := fs.ReadDir(w.root.FS(), w.rel)
	if err != nil {
		return list, err
	}
	if w.rel != "." {
		list.Parent = filepath.Dir(list.Current)
	}
	for _, entry := range entries {
		if directoriesOnly && entry.Type().IsRegular() {
			continue
		}
		if regularEntries && entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		rel := filepath.Join(w.rel, entry.Name())
		if w.hidden(rel) {
			continue
		}
		info, err := w.root.Stat(rel)
		if err != nil {
			continue
		}
		if info.IsDir() {
			list.Dirs = append(list.Dirs, entry.Name())
		} else if !directoriesOnly && info.Mode().IsRegular() {
			if len(list.Files) < 2048 {
				list.Files = append(list.Files, fileInfo(filepath.Join(w.base, rel), info))
			} else if regularEntries {
				list.Truncated = true
			}
		}
		if len(list.Dirs) >= 2048 {
			list.Truncated = regularEntries
			break
		}
	}
	return list, nil
}

func (w *workspace) search(ctx context.Context, keyword string) ([]SearchResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	matches := make([]SearchResult, 0, 20)
	needle := strings.ToLower(keyword)
	err := fs.WalkDir(w.root.FS(), w.rel, func(name string, entry fs.DirEntry, err error) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err != nil {
			return err
		}
		if entry.IsDir() && name != w.rel {
			if w.hidden(name) {
				return fs.SkipDir
			}
			base := entry.Name()
			if strings.HasPrefix(base, ".") ||
				base == "node_modules" || base == "vendor" || strings.Count(name, "/")-strings.Count(w.rel, "/") >= 5 {
				return fs.SkipDir
			}
		}
		if !entry.Type().IsRegular() || strings.HasPrefix(entry.Name(), ".") ||
			!strings.Contains(strings.ToLower(entry.Name()), needle) {
			return nil
		}
		dir, _ := filepath.Rel(w.rel, filepath.Dir(name))
		if dir == "." {
			dir = ""
		}
		matches = append(matches, SearchResult{Path: filepath.Join(w.base, name), Name: entry.Name(), Dir: dir})
		if len(matches) == cap(matches) {
			return fs.SkipAll
		}
		return nil
	})
	return matches, err
}

var workspaceWrites sync.Mutex

func writeWorkspaceFile(w *workspace, version string, data []byte) error {
	workspaceWrites.Lock()
	defer workspaceWrites.Unlock()
	stat, err := w.root.Lstat(w.rel)
	mode := fs.FileMode(0644)
	switch {
	case err == nil:
		if !stat.Mode().IsRegular() {
			return fmt.Errorf("only regular files can be edited")
		}
		if version == "" || fileInfo(w.rel, stat).Version != version {
			return fmt.Errorf("%w: reload %q before saving", ErrFileConflict, filepath.Join(w.base, w.rel))
		}
		mode = stat.Mode().Perm()
	case errors.Is(err, fs.ErrNotExist):
		if version != "" {
			return fmt.Errorf("%w: %q no longer exists", ErrFileConflict, filepath.Join(w.base, w.rel))
		}
	default:
		return err
	}
	temp := filepath.Join(filepath.Dir(w.rel), ".sophia-"+uuid.NewString())
	f, err := w.root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	defer w.root.Remove(temp)
	_, writeErr := f.Write(data)
	if err := errors.Join(writeErr, f.Close()); err != nil {
		return err
	}
	return w.root.Rename(temp, w.rel)
}

func (r *Runner) workspaceRequest(ctx context.Context, req Request, conn *websocket.Conn) error {
	w, err := r.requestWorkspace(req)
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer w.root.Close()
	fullPath := filepath.Join(w.base, w.rel)
	switch req.Operation {
	case OpStat:
		stat, err := w.root.Stat(w.rel)
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		info := fileInfo(fullPath, stat)
		if info.Dir {
			info.RealPath, err = filepath.EvalSymlinks(filepath.Join(w.root.Name(), w.rel))
			if err != nil {
				return WriteReply(conn, nil, err)
			}
		}
		return WriteReply(conn, info, nil)
	case OpList:
		result, err := w.list(req.Query == ListRegularEntries, req.Query == ListDirectoriesOnly)
		return WriteReply(conn, result, err)
	case OpMkdir:
		if w.rel == "." {
			return WriteReply(conn, nil, fmt.Errorf("directory already exists"))
		}
		return WriteReply(conn, fullPath, w.root.Mkdir(w.rel, 0755))
	case OpSearch:
		matches, err := w.search(ctx, req.Query)
		return WriteReply(conn, matches, err)
	case OpGit:
		dir, err := w.directory()
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		return WriteReply(conn, agent.GitBranch(dir), nil)
	case OpRead:
		file, err := w.root.Open(w.rel)
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		defer file.Close()
		stat, err := file.Stat()
		if err != nil {
			return WriteReply(conn, nil, err)
		}
		if !stat.Mode().IsRegular() {
			return WriteReply(conn, nil, fmt.Errorf("only regular files are readable"))
		}
		if req.Size > 0 && stat.Size() > req.Size {
			return WriteReply(conn, fileInfo(fullPath, stat), nil)
		}
		if err := WriteReply(conn, fileInfo(fullPath, stat), nil); err != nil {
			return err
		}
		stream := &Stream{Conn: conn}
		if _, err := io.CopyN(stream, file, stat.Size()); err != nil {
			return err
		}
		return stream.Finish()
	case OpWrite:
		var data []byte
		if err := json.Unmarshal(req.Data, &data); err != nil {
			return WriteReply(conn, nil, err)
		}
		if len(data) > 1<<20 {
			return WriteReply(conn, nil, fmt.Errorf("content exceeds 1 MiB"))
		}
		return WriteReply(conn, nil, writeWorkspaceFile(w, req.Version, data))
	}
	return WriteReply(conn, nil, fmt.Errorf("unknown workspace operation %q", req.Operation))
}

func (r *Runner) requestWorkspace(req Request) (*workspace, error) {
	if req.Scope == "" {
		return openWorkspace(req.Roots, req.Path, r.StateDir)
	}
	name := req.Path
	if name == "" {
		name = req.Scope
	}
	rel, ok := relativePath(req.Scope, name)
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrPathPermission, name)
	}
	target, err := openWorkspace(req.Roots, name, r.StateDir)
	if err != nil {
		return nil, err
	}
	_ = target.root.Close()
	parent, err := openWorkspace(req.Roots, req.Scope, r.StateDir)
	if err != nil {
		return nil, err
	}
	defer parent.root.Close()
	root, err := parent.root.OpenRoot(parent.rel)
	if err != nil {
		return nil, err
	}
	return &workspace{root: root, base: req.Scope, rel: rel, stateDir: parent.stateDir}, nil
}

func (r *Runner) resolveWorkdir(req Request) (string, error) {
	template := req.Path
	dir, err := workdir.Expand(template)
	if err != nil {
		return "", err
	}
	req.Path = dir
	w, err := r.requestWorkspace(req)
	if err != nil {
		if errors.Is(err, ErrPathPermission) {
			return "", fmt.Errorf("%w: %q", ErrPathPermission, template)
		}
		return "", workdir.ValidationError(template, err)
	}
	defer w.root.Close()
	stat, err := w.root.Stat(w.rel)
	if err != nil {
		return "", workdir.ValidationError(template, err)
	}
	if !stat.IsDir() {
		return "", fmt.Errorf("%q is not a directory", template)
	}
	return filepath.Join(w.base, w.rel), nil
}

func (r *Runner) stageAttachment(req Request, conn *websocket.Conn) error {
	if req.Size < 0 || req.Size > 64<<20 || !validAttachmentComponent(req.Path) || !validAttachmentComponent(req.Query) {
		return WriteReply(conn, nil, fmt.Errorf("invalid staged attachment"))
	}
	dir := filepath.Join(r.StateDir, "attachments", req.Query)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return WriteReply(conn, nil, err)
	}
	name := filepath.Join(dir, req.Path)
	temp, err := os.CreateTemp(dir, ".incoming-")
	if err != nil {
		return WriteReply(conn, nil, err)
	}
	defer os.Remove(temp.Name())
	defer temp.Close()
	if err := WriteReply(conn, name, nil); err != nil {
		return err
	}
	readDeadline := time.Now().Add(15 * time.Minute)
	_ = conn.SetReadDeadline(readDeadline)
	sum := sha256.New()
	if _, err := io.CopyN(io.MultiWriter(temp, sum), &Stream{Conn: conn}, req.Size); err != nil {
		return WriteReply(conn, nil, err)
	}
	if fmt.Sprintf("%x", sum.Sum(nil)) != req.Version {
		return WriteReply(conn, nil, fmt.Errorf("attachment checksum mismatch"))
	}
	if err := temp.Close(); err != nil {
		return WriteReply(conn, nil, err)
	}
	return WriteReply(conn, nil, os.Rename(temp.Name(), name))
}

func validAttachmentComponent(name string) bool {
	return name != "." && filepath.IsLocal(name) && filepath.Base(name) == name
}

func (r Runner) cleanupJob(id string) error {
	if !validAttachmentComponent(id) {
		return fmt.Errorf("invalid Job identifier")
	}
	root, err := os.OpenRoot(r.StateDir)
	if err != nil {
		return err
	}
	defer root.Close()
	return root.RemoveAll(filepath.Join("attachments", id))
}
