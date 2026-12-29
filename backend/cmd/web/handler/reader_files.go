package handler

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/daemon"
	"github.com/fanlv/sophia/backend/pkg/fileserver"
	fsmodel "github.com/fanlv/sophia/backend/pkg/fileserver/model"
	"github.com/fanlv/sophia/backend/services/environments"
	"github.com/fanlv/sophia/backend/services/reader"
	"github.com/fanlv/sophia/backend/types/model"
)

type readerWorkspace struct {
	environmentID string
	environments  *environments.Service
}

func localReaderFile(name, scope string) (fileserver.FileReader, error) {
	files := fileReaderForPath(name, true)
	if files == nil {
		return nil, fmt.Errorf("%w: %q is outside the allowed directories", os.ErrPermission, name)
	}
	if scope == "" {
		return files, nil
	}
	resolved, err := filepath.EvalSymlinks(name)
	if err != nil {
		return nil, err
	}
	if resolved != name || !hasPathPrefix(name, scope) {
		return nil, fmt.Errorf("%w: %q is outside the library directory or is a symbolic link", os.ErrPermission, name)
	}
	return fileserver.NewRootFileReader(scope), nil
}

func (w readerWorkspace) Stat(ctx context.Context, name string) (reader.Entry, error) {
	if w.environmentID != model.LocalEnvironmentID {
		var result daemon.FileInfo
		err := w.environments.Call(ctx, w.environmentID, daemon.Request{Operation: daemon.OpStat, Path: name}, &result)
		return reader.Entry{Name: filepath.Base(result.Path), Path: result.Path, Dir: result.Dir}, err
	}
	files, err := localReaderFile(name, "")
	if err != nil {
		return reader.Entry{}, err
	}
	result, err := files.FileStat(&fsmodel.FileStatRequest{Path: name})
	if err != nil {
		return reader.Entry{}, err
	}
	if !result.Exists {
		return reader.Entry{}, &os.PathError{Op: "stat", Path: name, Err: os.ErrNotExist}
	}
	resolved, err := filepath.EvalSymlinks(name)
	if err != nil {
		return reader.Entry{}, err
	}
	if !result.IsDir && !strings.HasPrefix(result.Mode, "-") {
		return reader.Entry{}, fileserver.ErrUnsupportedFileMode
	}
	return reader.Entry{Name: filepath.Base(resolved), Path: resolved, Dir: result.IsDir}, nil
}

func (w readerWorkspace) List(ctx context.Context, name, scope string) (reader.Directory, error) {
	if w.environmentID != model.LocalEnvironmentID {
		var result daemon.Listing
		err := w.environments.Call(ctx, w.environmentID, daemon.Request{Operation: daemon.OpList, Path: name, Scope: scope, Query: daemon.ListRegularEntries}, &result)
		if err != nil {
			return reader.Directory{}, err
		}
		listing := reader.Directory{Path: result.Current, Name: filepath.Base(result.Current), Parent: result.Parent, Truncated: result.Truncated}
		for _, dir := range result.Dirs {
			listing.Dirs = append(listing.Dirs, reader.Entry{Name: dir, Path: filepath.Join(result.Current, dir), Dir: true})
		}
		for _, file := range result.Files {
			listing.Files = append(listing.Files, reader.Entry{Name: file.Name, Path: file.Path})
		}
		return listing, nil
	}
	files, err := localReaderFile(name, scope)
	if err != nil {
		return reader.Directory{}, err
	}
	resolved, err := filepath.EvalSymlinks(name)
	if err != nil {
		return reader.Directory{}, err
	}
	if resolved != name {
		files, err = localReaderFile(resolved, scope)
		if err != nil {
			return reader.Directory{}, err
		}
		name = resolved
	}
	result, err := files.FileList(&fsmodel.FileListRequest{Path: name})
	if err != nil {
		return reader.Directory{}, err
	}
	listing := reader.Directory{Path: name, Name: filepath.Base(name)}
	if parent := filepath.Dir(name); scope == "" && parent != name && fileReaderForPath(parent, true) != nil {
		listing.Parent = parent
	}
	for _, file := range result.Files {
		if isPrivateFilePath(file.Path) {
			continue
		}
		entry := reader.Entry{Name: file.Name, Path: file.Path, Dir: file.IsDir}
		if file.IsDir {
			listing.Dirs = append(listing.Dirs, entry)
		} else if strings.HasPrefix(file.Mode, "-") {
			listing.Files = append(listing.Files, entry)
		}
	}
	return listing, nil
}

func (w readerWorkspace) Open(ctx context.Context, name, scope string, limit int64) (reader.OpenedFile, error) {
	if w.environmentID != model.LocalEnvironmentID {
		var result daemon.FileInfo
		stream, err := w.environments.Open(ctx, w.environmentID, daemon.Request{Operation: daemon.OpRead, Path: name, Scope: scope, Size: limit}, &result)
		if err != nil {
			return reader.OpenedFile{}, err
		}
		return reader.OpenedFile{ReadCloser: stream, Size: result.Size, Modified: result.ModTime}, nil
	}
	files, err := localReaderFile(name, scope)
	if err != nil {
		return reader.OpenedFile{}, err
	}
	file, err := files.FileDownload(name)
	if err != nil {
		return reader.OpenedFile{}, err
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return reader.OpenedFile{}, err
	}
	return reader.OpenedFile{ReadCloser: file, Size: info.Size(), Modified: info.ModTime()}, nil
}

func (w readerWorkspace) Search(ctx context.Context, path string, opts fileserver.SearchOptions) (fileserver.SearchResult, error) {
	if w.environmentID == model.LocalEnvironmentID {
		if _, err := localReaderFile(path, path); err != nil {
			return fileserver.SearchResult{}, err
		}
		root, err := os.OpenRoot(path)
		if err != nil {
			return fileserver.SearchResult{}, err
		}
		defer root.Close()
		return fileserver.SearchRoot(ctx, root, path, opts, func(rel string) bool {
			return isPrivateFilePath(filepath.Join(path, rel))
		})
	}

	var result fileserver.SearchResult
	err := w.environments.Call(ctx, w.environmentID, daemon.Request{
		Operation: daemon.OpReaderSearch, Path: path, Query: opts.Query, ShowHidden: opts.ShowHidden,
	}, &result)
	if err == nil || !strings.HasSuffix(err.Error(), fmt.Sprintf("unsupported daemon operation %q", daemon.OpReaderSearch)) {
		return result, err
	}
	// Older daemons still support scoped listings and reads.
	list := func(ctx context.Context, dir string) (fileserver.SearchDirectory, error) {
		listing, err := w.List(ctx, dir, path)
		result := fileserver.SearchDirectory{Truncated: listing.Truncated}
		for _, entry := range listing.Dirs {
			result.Dirs = append(result.Dirs, entry.Name)
		}
		for _, entry := range listing.Files {
			result.Files = append(result.Files, entry.Name)
		}
		return result, err
	}
	open := func(ctx context.Context, name string) (io.ReadCloser, error) {
		file, err := w.Open(ctx, name, path, 0)
		return file.ReadCloser, err
	}
	return fileserver.SearchTree(ctx, path, opts, list, open)
}
