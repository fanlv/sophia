package reader

import (
	"context"
	"slices"
	"strings"

	"github.com/fanlv/sophia/backend/pkg/fileserver"
	"github.com/fanlv/sophia/backend/repository"
)

func (l *Library) Search(ctx context.Context, scope repository.ReaderScope, opts fileserver.SearchOptions, search func(context.Context, string, fileserver.SearchOptions) (fileserver.SearchResult, error)) (fileserver.SearchResult, error) {
	result := fileserver.SearchResult{Files: []fileserver.SearchHit{}}
	state, err := l.repo.Load(scope)
	if err != nil || strings.TrimSpace(opts.Query) == "" {
		return result, err
	}
	dirs := slices.Clone(state.OpenedDirs)
	for _, root := range state.Roots {
		if !slices.Contains(dirs, root.Path) {
			dirs = append(dirs, root.Path)
		}
	}
	seen := make(map[string]bool)
	var names, contents []fileserver.SearchHit
	var firstError error
	searched := false
	for _, dir := range dirs {
		if ctx.Err() != nil {
			result.Warning = ctx.Err().Error()
			break
		}
		matches, err := search(ctx, dir, opts)
		if err != nil {
			if firstError == nil {
				firstError = err
			}
			continue
		}
		searched = true
		if result.Warning == "" {
			result.Warning = matches.Warning
		}
		result.Limited = result.Limited || matches.Limited
		for _, hit := range matches.Files {
			if seen[hit.Path] {
				continue
			}
			seen[hit.Path] = true
			if hit.Line == 0 {
				names = append(names, hit)
			} else {
				contents = append(contents, hit)
			}
		}
		if len(names) > fileserver.SearchResultLimit {
			break
		}
	}
	if firstError != nil {
		if !searched {
			return result, firstError
		}
		if result.Warning == "" {
			result.Warning = firstError.Error()
		}
	}
	result.Files = append(result.Files, names...)
	result.Files = append(result.Files, contents...)
	result.Limited = result.Limited || len(result.Files) > fileserver.SearchResultLimit
	result.Files = result.Files[:min(len(result.Files), fileserver.SearchResultLimit)]
	return result, nil
}
