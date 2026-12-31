package handler

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/cloudwego/hertz/pkg/app"
	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	fsmodel "github.com/fanlv/sophia/backend/pkg/fileserver/model"
	"github.com/fanlv/sophia/backend/pkg/httputil"
	"github.com/fanlv/sophia/backend/pkg/logger"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/types/model"
)

// defaultBrowseRoot is the root we use when the client asks for a directory
// listing without supplying a path. We pick the first entry in the file
// handlers' allow-list (LOCAL_MEMORY by default) rather than $HOME so a
// misconfigured deployment can't be used to enumerate arbitrary user files.
func defaultBrowseRoot() (string, error) {
	for _, r := range allowedRoots() {
		if r != "" {
			return r, nil
		}
	}
	home, err := fileserver.UserHomeDir()
	if err != nil {
		return "", err
	}
	return home, nil
}

// directoryBrowsePaths includes each allowed root and the directories that lead to it.
func directoryBrowsePaths() map[string]bool {
	paths := make(map[string]bool)
	add := func(path string) {
		for path = filepath.Clean(path); !paths[path]; path = filepath.Dir(path) {
			paths[path] = true
		}
	}
	sb := fileserver.GetFileManager()
	for _, root := range append(allowedRoots(), systemTempRoots()...) {
		if !filepath.IsAbs(root) || isPrivateFilePath(root) {
			continue
		}
		add(root)
		if resolved, err := sb.FileEvalSymlinks(&fsmodel.FileEvalSymlinksRequest{Path: root}); err == nil {
			add(resolved.ResolvedPath)
		}
	}
	return paths
}

// ListDir lists a directory for file browsing or path selection.
func (h *Handler) ListDir(ctx context.Context, c *app.RequestContext) {
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	showFiles := strings.EqualFold(strings.TrimSpace(c.Query("showFiles")), "true")
	if environmentID != model.LocalEnvironmentID {
		query := ""
		if !showFiles {
			query = daemon.ListDirectoriesOnly
		}
		var listing daemon.Listing
		if err := h.environments.Call(ctx, environmentID, daemon.Request{
			Operation: daemon.OpList, Path: string(c.Query("path")), Query: query,
		}, &listing); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		if !showFiles {
			listing.Files = []daemon.FileInfo{}
		}
		c.JSON(http.StatusOK, listing)
		return
	}
	includeAncestors := strings.EqualFold(strings.TrimSpace(string(c.Query("includeAncestors"))), "true")
	dirPath := string(c.Query("path"))
	if !includeAncestors || !filepath.IsAbs(dirPath) {
		dirPath = strings.TrimSpace(dirPath)
	}

	if dirPath == "" {
		root, err := defaultBrowseRoot()
		if err != nil {
			httputil.InternalError(c, "cannot get default browse dir: "+err.Error())
			return
		}
		dirPath = root
	}

	// Must be absolute path
	if !filepath.IsAbs(dirPath) {
		httputil.BadRequest(c, "path must be absolute")
		return
	}

	// Clean the path to prevent traversal
	dirPath = filepath.Clean(dirPath)

	parent := filepath.Dir(dirPath)
	sb := fileReaderForPath(dirPath, true)
	canReadContents := sb != nil
	canReadParent := parent != dirPath && fileReaderForPath(parent, true) != nil
	var browsePaths map[string]bool
	if includeAncestors && (!canReadContents || (parent != dirPath && !canReadParent)) {
		browsePaths = directoryBrowsePaths()
	}
	canBrowse := func(path string) bool {
		return browsePaths[path] && !isPrivateFilePath(path)
	}
	if !canReadContents {
		if !canBrowse(dirPath) {
			filePathForbidden(c)
			return
		}
		sb = fileserver.GetFileManager()
	}

	listResult, err := sb.FileList(&fsmodel.FileListRequest{Path: dirPath, DirectoriesOnly: !showFiles && canReadContents})
	if err != nil {
		reportFileReadError(ctx, c, "ListDir", err)
		return
	}

	dirs := make([]string, 0)
	type fileInfo struct {
		Name    string `json:"name"`
		Size    int64  `json:"size"`
		ModTime string `json:"modTime"`
	}
	files := make([]fileInfo, 0)

	for _, f := range listResult.Files {
		if isPrivateFilePath(f.Path) {
			continue
		}
		if !canReadContents {
			if !canBrowse(f.Path) {
				continue
			}
			if !f.IsDir {
				stat, err := sb.FileStat(&fsmodel.FileStatRequest{Path: f.Path})
				if err != nil || !stat.IsDir {
					continue
				}
			}
			dirs = append(dirs, f.Name)
			continue
		}
		if f.IsDir {
			dirs = append(dirs, f.Name)
		} else if showFiles {
			files = append(files, fileInfo{
				Name:    f.Name,
				Size:    f.Size,
				ModTime: time.Unix(f.ModTimeUnix, 0).Format("2006-01-02T15:04:05Z07:00"),
			})
		}
	}
	sort.Strings(dirs)

	if parent == dirPath || (!canReadParent && !canBrowse(parent)) {
		parent = ""
	}

	result := map[string]any{
		"code":    0,
		"current": dirPath,
		"parent":  parent,
		"dirs":    dirs,
	}
	if showFiles {
		result["files"] = files
	}
	c.JSON(http.StatusOK, result)
}

// MkDir creates a new directory under the given parent path.
func (h *Handler) MkDir(ctx context.Context, c *app.RequestContext) {
	var req struct {
		Parent string `json:"parent"`
		Name   string `json:"name"`
		fileExecutionTarget
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request")
		return
	}
	req.Parent = strings.TrimSpace(req.Parent)
	req.Name = strings.TrimSpace(req.Name)
	if req.Parent == "" || req.Name == "" {
		httputil.BadRequest(c, "parent and name are required")
		return
	}
	if !filepath.IsAbs(req.Parent) {
		httputil.BadRequest(c, "parent must be absolute path")
		return
	}
	// Prevent path traversal in name
	if strings.Contains(req.Name, "/") || strings.Contains(req.Name, "\\") || req.Name == ".." || req.Name == "." {
		httputil.BadRequest(c, "invalid directory name")
		return
	}

	dirPath := filepath.Join(filepath.Clean(req.Parent), req.Name)
	environmentID, ok := h.fileEnvironment(c, req.fileExecutionTarget, environments.FileWrite)
	if !ok {
		return
	}
	if environmentID != model.LocalEnvironmentID {
		if err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpMkdir, Path: dirPath}, nil); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		c.JSON(http.StatusOK, map[string]any{"code": 0, "path": dirPath})
		return
	}
	if !isPathInAllowedRegion(dirPath) {
		c.JSON(http.StatusForbidden, httputil.ErrResponse{Code: -1, Msg: "access denied: path is outside allowed directories"})
		return
	}
	sb := fileserver.GetFileManager()
	if err := sb.MkDir(&fsmodel.MkDirRequest{Path: dirPath}); err != nil {
		httputil.InternalErrorLog(ctx, c, "MkDir", err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "path": dirPath})
}

func (h *Handler) FileExists(ctx context.Context, c *app.RequestContext) {
	p := strings.TrimSpace(string(c.Query("path")))
	if p == "" {
		c.JSON(http.StatusOK, map[string]any{"code": 0, "exists": false})
		return
	}
	if !filepath.IsAbs(p) {
		c.JSON(http.StatusOK, map[string]any{"code": 0, "exists": false})
		return
	}
	cleaned := filepath.Clean(p)
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	if environmentID != model.LocalEnvironmentID && !h.localSessionAttachment(c, c.Query("jobId"), cleaned) {
		var info daemon.FileInfo
		err := h.environments.Call(ctx, environmentID, daemon.Request{Operation: daemon.OpStat, Path: cleaned}, &info)
		if errors.Is(err, environments.ErrOffline) || errors.Is(err, environments.ErrInactive) {
			writeRemoteFileError(c, err)
			return
		}
		c.JSON(http.StatusOK, map[string]any{"code": 0, "exists": err == nil && !info.Dir})
		return
	}
	sb := h.conversationFileReader(ctx, c, cleaned, c.Query("jobId"), false)
	if sb == nil {
		// Refuse to leak existence of files outside the whitelist. Returning
		// exists:false is intentional — a forbidden signal would let a caller
		// probe the parent-dir whitelist by brute force.
		c.JSON(http.StatusOK, map[string]any{"code": 0, "exists": false})
		return
	}
	stat, err := sb.FileStat(&fsmodel.FileStatRequest{Path: cleaned})
	exists := err == nil && stat.Exists && !stat.IsDir
	c.JSON(http.StatusOK, map[string]any{"code": 0, "exists": exists})
}

// SearchFiles searches for files matching a keyword under the given directory.
func (h *Handler) SearchFiles(ctx context.Context, c *app.RequestContext) {
	keyword := strings.TrimSpace(string(c.Query("keyword")))
	dirPath := strings.TrimSpace(string(c.Query("dir")))
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	if environmentID != model.LocalEnvironmentID {
		var files []daemon.SearchResult
		if err := h.environments.Call(ctx, environmentID, daemon.Request{
			Operation: daemon.OpSearch, Path: dirPath, Query: keyword,
		}, &files); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		c.JSON(http.StatusOK, map[string]any{"code": 0, "files": files})
		return
	}

	if dirPath == "" {
		root, err := defaultBrowseRoot()
		if err != nil {
			httputil.InternalError(c, "cannot get default browse dir: "+err.Error())
			return
		}
		dirPath = root
	}

	if !filepath.IsAbs(dirPath) {
		httputil.BadRequest(c, "dir must be absolute path")
		return
	}
	dirPath = filepath.Clean(dirPath)

	sb := fileReaderForPath(dirPath, true)
	if sb == nil {
		filePathForbidden(c)
		return
	}

	keywordLower := strings.ToLower(keyword)

	type fileResult struct {
		Path string `json:"path"`
		Name string `json:"name"`
		Dir  string `json:"dir"`
	}

	var results []fileResult
	const maxResults = 20
	const maxDepth = 5

	// Bound the search with an independent deadline so a slow FS or an
	// over-broad keyword can't pin a Hertz worker at the server's idle
	// timeout. 3s is enough for any healthy directory tree the caller can
	// reasonably expect to search under (depth=5, results=20).
	searchCtx, searchCancel := context.WithTimeout(ctx, 3*time.Second)
	defer searchCancel()

	skipDirs := map[string]bool{
		"node_modules": true, ".git": true, ".svn": true, ".hg": true,
		"__pycache__": true, ".idea": true, ".vscode": true, "vendor": true,
		"dist": true, "build": true, ".next": true, "target": true,
	}

	// listDirWithTimeout runs FileList on a background goroutine so a
	// stalled filesystem call can't outlive searchCtx's deadline. The
	// FileManager interface is context-unaware, so this is the cheapest
	// way to enforce the 3s bound on the hot path.
	listDirWithTimeout := func(dir string) (*fsmodel.FileListResult, error) {
		type listResp struct {
			res *fsmodel.FileListResult
			err error
		}
		resCh := make(chan listResp, 1)
		go func() {
			r, err := sb.FileList(&fsmodel.FileListRequest{Path: dir})
			resCh <- listResp{res: r, err: err}
		}()
		select {
		case <-searchCtx.Done():
			return nil, searchCtx.Err()
		case r := <-resCh:
			return r.res, r.err
		}
	}

	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if searchCtx.Err() != nil || depth > maxDepth || len(results) >= maxResults {
			return
		}
		listResult, err := listDirWithTimeout(dir)
		if err != nil {
			logger.Warnf(ctx, "[file.search] list dir failed: root=%s dir=%s keyword=%q depth=%d results=%d err=%v", dirPath, dir, keyword, depth, len(results), err)
			return
		}
		for _, f := range listResult.Files {
			if len(results) >= maxResults {
				return
			}
			name := f.Name
			if strings.HasPrefix(name, ".") {
				continue
			}
			if f.IsDir {
				if skipDirs[name] || isPrivateFilePath(f.Path) {
					continue
				}
				walk(filepath.Join(dir, name), depth+1)
			} else {
				if (keyword == "" || strings.Contains(strings.ToLower(name), keywordLower)) && !isPrivateFilePath(f.Path) {
					relDir, _ := filepath.Rel(dirPath, dir)
					if relDir == "." {
						relDir = ""
					}
					results = append(results, fileResult{
						Path: filepath.Join(dir, name),
						Name: name,
						Dir:  relDir,
					})
				}
			}
		}
	}

	walk(dirPath, 0)
	if results == nil {
		results = []fileResult{}
	}

	c.JSON(http.StatusOK, map[string]any{
		"code":  0,
		"files": results,
	})
}

// GetRecentDirs returns the list of recently used directories.
func (h *Handler) GetRecentDirs(ctx context.Context, c *app.RequestContext) {
	environmentID, ok := h.fileEnvironment(c, fileExecutionTarget{}, environments.FileRead)
	if !ok {
		return
	}
	if environmentID != model.LocalEnvironmentID {
		record, err := h.environments.Details(environmentID)
		if err != nil {
			writeRemoteFileError(c, err)
			return
		}
		c.JSON(http.StatusOK, map[string]any{"code": 0, "dirs": append([]string{}, record.RecentDirs...)})
		return
	}
	dirs, err := h.recentDirsService.List()
	if err != nil {
		httputil.InternalErrorLog(ctx, c, "GetRecentDirs", err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0, "dirs": dirs})
}

// AddRecentDir adds a directory to the recent list.
func (h *Handler) AddRecentDir(ctx context.Context, c *app.RequestContext) {
	var req struct {
		Dir string `json:"dir"`
		fileExecutionTarget
	}
	if err := c.BindJSON(&req); err != nil {
		httputil.BadRequest(c, "invalid request")
		return
	}
	req.Dir = strings.TrimSpace(req.Dir)
	if req.Dir == "" {
		httputil.BadRequest(c, "dir is required")
		return
	}
	if !filepath.IsAbs(req.Dir) {
		httputil.BadRequest(c, "dir must be absolute path")
		return
	}
	req.Dir = filepath.Clean(req.Dir)
	environmentID, ok := h.fileEnvironment(c, req.fileExecutionTarget, environments.FileRead)
	if !ok {
		return
	}
	if environmentID != model.LocalEnvironmentID {
		if err := h.validateExecutionDirectory(ctx, environmentID, req.Dir); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		if err := h.environments.RememberDirectory(environmentID, req.Dir); err != nil {
			writeRemoteFileError(c, err)
			return
		}
		c.JSON(http.StatusOK, map[string]any{"code": 0})
		return
	}

	sb := fileReaderForPath(req.Dir, true)
	if sb == nil {
		filePathForbidden(c)
		return
	}

	stat, err := sb.FileStat(&fsmodel.FileStatRequest{Path: req.Dir})
	if err != nil {
		reportFileReadError(ctx, c, "AddRecentDir/stat", err)
		return
	}
	if !stat.Exists || !stat.IsDir {
		httputil.BadRequest(c, "directory does not exist")
		return
	}

	if err := h.recentDirsService.Add(ctx, req.Dir); err != nil {
		httputil.InternalErrorLog(ctx, c, "AddRecentDir", err)
		return
	}
	c.JSON(http.StatusOK, map[string]any{"code": 0})
}
