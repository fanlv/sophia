package reader

import (
	"fmt"
	"path/filepath"
	"slices"

	"github.com/fanlv/sophia/backend/repository"
)

func (l *Library) OpenedDirs(scope repository.ReaderScope) ([]string, error) {
	state, err := l.repo.Load(scope)
	return state.OpenedDirs, err
}

func (l *Library) OpenDirectory(scope repository.ReaderScope, entry Entry, replaces string) ([]string, error) {
	if !entry.Dir {
		return nil, fmt.Errorf("%w：请选择要打开的文件夹。", ErrInvalid)
	}
	if replaces != "" {
		var err error
		replaces, err = AbsolutePath(replaces)
		if err != nil {
			return nil, err
		}
		if replaces == entry.Path || !insideDirectory(replaces, entry.Path) {
			return nil, fmt.Errorf("%w：请选择当前目录的上级。", ErrInvalid)
		}
	}
	state, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		if replaces == "" || slices.Contains(state.OpenedDirs, replaces) {
			state.OpenedDirs = mergeOpenedDir(state.OpenedDirs, entry.Path, replaces)
		}
		return nil
	})
	return state.OpenedDirs, err
}

func (l *Library) RemoveOpenedDir(scope repository.ReaderScope, name string) ([]string, error) {
	name, err := AbsolutePath(name)
	if err != nil {
		return nil, err
	}
	state, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		if state.OpenedDirs == nil {
			state.OpenedDirs = []string{}
		}
		state.OpenedDirs = slices.DeleteFunc(state.OpenedDirs, func(dir string) bool { return dir == name })
		return nil
	})
	return state.OpenedDirs, err
}

func (l *Library) ImportOpenedDirs(scope repository.ReaderScope, paths []string) ([]string, error) {
	state, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		if state.OpenedDirs != nil {
			return nil
		}
		state.OpenedDirs = []string{}
		seen := make(map[string]bool, len(paths))
		for _, path := range paths {
			name, err := AbsolutePath(path)
			if err != nil || seen[name] {
				continue
			}
			seen[name] = true
			state.OpenedDirs = append(state.OpenedDirs, name)
		}
		state.OpenedDirs = slices.DeleteFunc(state.OpenedDirs, func(dir string) bool {
			for parent := filepath.Dir(dir); parent != dir; parent = filepath.Dir(dir) {
				if seen[parent] {
					return true
				}
				dir = parent
			}
			return false
		})
		return nil
	})
	return state.OpenedDirs, err
}

func insideDirectory(name, dir string) bool {
	relative, err := filepath.Rel(dir, name)
	return err == nil && filepath.IsLocal(relative)
}

func mergeOpenedDir(dirs []string, name, replaces string) []string {
	if slices.ContainsFunc(dirs, func(dir string) bool { return insideDirectory(name, dir) }) {
		return dirs
	}
	next := make([]string, 0, len(dirs)+1)
	inserted := false
	for _, dir := range dirs {
		if !insideDirectory(dir, name) {
			next = append(next, dir)
		} else if !inserted && (replaces == "" || dir == replaces) {
			next = append(next, name)
			inserted = true
		}
	}
	if !inserted {
		next = slices.Insert(next, 0, name)
	}
	return next
}
