package fileserver

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const SearchResultLimit = 200

type SearchOptions struct {
	Query      string
	ShowHidden bool
}

type SearchHit struct {
	Path    string `json:"path"`
	Snippet string `json:"snippet,omitempty"`
	Line    int    `json:"line,omitempty"`
}

type SearchResult struct {
	Files   []SearchHit `json:"files"`
	Limited bool        `json:"limited"`
	Warning string      `json:"warning,omitempty"`
}

type SearchDirectory struct {
	Dirs, Files []string
	Truncated   bool
}

func IsHiddenEntry(name string) bool {
	return strings.HasPrefix(name, ".") || name == "node_modules" || name == "__pycache__"
}

// SearchRoot scans an already authorized root. skip receives root-relative paths.
func SearchRoot(ctx context.Context, root *os.Root, base string, opts SearchOptions, skip func(string) bool) (SearchResult, error) {
	list := func(ctx context.Context, path string) (SearchDirectory, error) {
		rel, _ := filepath.Rel(base, path)
		entries, err := fs.ReadDir(root.FS(), filepath.ToSlash(rel))
		var listing SearchDirectory
		if err != nil {
			return listing, err
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return listing, err
			}
			name := entry.Name()
			if (!opts.ShowHidden && IsHiddenEntry(name)) || (!entry.IsDir() && !entry.Type().IsRegular()) || skip(filepath.Join(rel, name)) {
				continue
			}
			if entry.IsDir() {
				listing.Dirs = append(listing.Dirs, name)
			} else {
				listing.Files = append(listing.Files, name)
			}
		}
		return listing, nil
	}
	open := func(_ context.Context, path string) (io.ReadCloser, error) {
		rel, _ := filepath.Rel(base, path)
		if skip(rel) {
			return nil, &os.PathError{Op: "open", Path: path, Err: os.ErrPermission}
		}
		return openRegularRootFile(root, rel, path)
	}
	return SearchTree(ctx, base, opts, list, open)
}

// SearchTree ranks path matches ahead of content matches. Keep walking for
// filenames after the content results fill up.
func SearchTree(ctx context.Context, root string, opts SearchOptions, list func(context.Context, string) (SearchDirectory, error), open func(context.Context, string) (io.ReadCloser, error)) (SearchResult, error) {
	result := SearchResult{Files: []SearchHit{}}
	terms := strings.Fields(strings.ToLower(opts.Query))
	if len(terms) == 0 {
		return result, nil
	}
	var names, contents []SearchHit
	dirs := []string{root}
scan:
	for len(dirs) > 0 && ctx.Err() == nil {
		dir := dirs[0]
		dirs = dirs[1:]
		listing, err := list(ctx, dir)
		if err != nil {
			if dir == root {
				return result, err
			}
			if result.Warning == "" {
				result.Warning = err.Error()
			}
			continue
		}
		if listing.Truncated && result.Warning == "" {
			result.Warning = fmt.Sprintf("目录 %q 的列表已截断。", dir)
		}
		for _, name := range listing.Dirs {
			if opts.ShowHidden || !IsHiddenEntry(name) {
				dirs = append(dirs, filepath.Join(dir, name))
			}
		}
		for _, name := range listing.Files {
			if ctx.Err() != nil {
				break scan
			}
			if !opts.ShowHidden && IsHiddenEntry(name) {
				continue
			}
			path := filepath.Join(dir, name)
			relative, _ := filepath.Rel(root, path)
			if matchesSearchTerms(strings.ToLower(filepath.ToSlash(relative)), terms) {
				names = append(names, SearchHit{Path: path})
				if len(names) > SearchResultLimit {
					break scan
				}
				continue
			}
			if len(contents) > SearchResultLimit {
				continue
			}
			snippet, line, err := searchFileContents(ctx, path, terms, open)
			if err != nil && result.Warning == "" {
				result.Warning = err.Error()
			}
			if line > 0 {
				contents = append(contents, SearchHit{Path: path, Snippet: snippet, Line: line})
			}
		}
	}
	if ctx.Err() != nil {
		result.Warning = ctx.Err().Error()
	}
	result.Files = append(result.Files, names...)
	result.Files = append(result.Files, contents...)
	result.Limited = len(result.Files) > SearchResultLimit
	result.Files = result.Files[:min(len(result.Files), SearchResultLimit)]
	return result, nil
}

func matchesSearchTerms(text string, terms []string) bool {
	for _, term := range terms {
		if !strings.Contains(text, term) {
			return false
		}
	}
	return true
}
