package reader

import (
	"cmp"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

type Library struct{ repo repository.ReaderRepository }

func (l *Library) Roots(scope repository.ReaderScope) ([]model.ReaderRoot, error) {
	state, err := l.repo.Load(scope)
	return state.Roots, err
}

func (l *Library) Root(scope repository.ReaderScope, id string) (model.ReaderRoot, error) {
	roots, err := l.Roots(scope)
	if err != nil {
		return model.ReaderRoot{}, err
	}
	for _, root := range roots {
		if root.ID == id {
			return root, nil
		}
	}
	return model.ReaderRoot{}, fmt.Errorf("%w：此目录尚未添加或已被移除。", os.ErrNotExist)
}

func (l *Library) AddRoot(scope repository.ReaderScope, entry Entry) ([]model.ReaderRoot, error) {
	if !entry.Dir || filepath.Dir(entry.Path) == entry.Path {
		return nil, fmt.Errorf("%w：请选择要添加的文件夹。", ErrInvalid)
	}
	state, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		for _, root := range state.Roots {
			if root.Path == entry.Path {
				return fmt.Errorf("%w：这个目录已经在文库中。", ErrConflict)
			}
		}
		state.Roots = slices.Insert(state.Roots, 0, model.ReaderRoot{ID: uuid.NewString(), Name: entry.Name, Path: entry.Path})
		state.OpenedDirs = slices.DeleteFunc(state.OpenedDirs, func(dir string) bool {
			return insideDirectory(dir, entry.Path)
		})
		return nil
	})
	return state.Roots, err
}

func (l *Library) RemoveRoot(scope repository.ReaderScope, id string) ([]model.ReaderRoot, error) {
	state, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		index := slices.IndexFunc(state.Roots, func(root model.ReaderRoot) bool { return root.ID == id })
		if index < 0 {
			return fmt.Errorf("%w：该目录未被添加。", os.ErrNotExist)
		}
		state.Roots = slices.Delete(state.Roots, index, index+1)
		return nil
	})
	return state.Roots, err
}

func (l *Library) DeleteUserData(userID string) error { return l.repo.DeleteUserData(userID) }

const maxComments = 1_000

type CommentResult struct {
	Comment  *model.ReaderComment  `json:"comment,omitempty"`
	Comments []model.ReaderComment `json:"comments"`
	Cleared  int                   `json:"cleared,omitempty"`
}

func (l *Library) Comments(scope repository.ReaderScope, name string) (CommentResult, error) {
	state, err := l.repo.Load(scope)
	return CommentResult{Comments: append([]model.ReaderComment{}, state.Comments[name]...)}, err
}

func (l *Library) mutateComments(scope repository.ReaderScope, name string, mutate func(*CommentResult) error) (CommentResult, error) {
	var result CommentResult
	_, err := l.repo.Update(scope, func(state *repository.ReaderState) error {
		result.Comments = append([]model.ReaderComment{}, state.Comments[name]...)
		if err := mutate(&result); err != nil {
			return err
		}
		slices.SortFunc(result.Comments, func(a, b model.ReaderComment) int {
			return cmp.Or(cmp.Compare(a.StartLine, b.StartLine), cmp.Compare(a.EndLine, b.EndLine), cmp.Compare(a.CreatedAt, b.CreatedAt), strings.Compare(a.ID, b.ID))
		})
		if len(result.Comments) == 0 {
			delete(state.Comments, name)
		} else {
			state.Comments[name] = result.Comments
		}
		return nil
	})
	return result, err
}

func (l *Library) AddComment(scope repository.ReaderScope, name string, comment model.ReaderComment) (CommentResult, error) {
	now := time.Now().UnixMilli()
	comment.ID, comment.CreatedAt, comment.UpdatedAt = uuid.NewString(), now, now
	if err := sanitizeComment(&comment); err != nil {
		return CommentResult{}, err
	}
	return l.mutateComments(scope, name, func(result *CommentResult) error {
		if len(result.Comments) >= maxComments {
			return commentLimitError()
		}
		result.Comment = &comment
		result.Comments = append(result.Comments, comment)
		return nil
	})
}

func (l *Library) EditComment(scope repository.ReaderScope, name, id, content string) (CommentResult, error) {
	content, err := cleanCommentContent(content)
	if err != nil {
		return CommentResult{}, err
	}
	return l.mutateComments(scope, name, func(result *CommentResult) error {
		index := findComment(result.Comments, id)
		if index < 0 {
			return missingCommentError()
		}
		updated := result.Comments[index]
		updated.Content, updated.UpdatedAt = content, time.Now().UnixMilli()
		result.Comments[index], result.Comment = updated, &updated
		return nil
	})
}

func (l *Library) RemoveComment(scope repository.ReaderScope, name, id string) (CommentResult, error) {
	return l.mutateComments(scope, name, func(result *CommentResult) error {
		if id == "" {
			result.Cleared = len(result.Comments)
			result.Comments = result.Comments[:0]
			return nil
		}
		index := findComment(result.Comments, id)
		if index < 0 {
			return missingCommentError()
		}
		result.Comments = slices.Delete(result.Comments, index, index+1)
		return nil
	})
}

func (l *Library) RestoreComments(scope repository.ReaderScope, name string, comments []model.ReaderComment) (CommentResult, error) {
	if len(comments) > maxComments {
		return CommentResult{}, commentLimitError()
	}
	for i := range comments {
		if err := sanitizeComment(&comments[i]); err != nil {
			return CommentResult{}, err
		}
	}
	return l.mutateComments(scope, name, func(result *CommentResult) error {
		seen := make(map[string]bool, len(result.Comments))
		for _, comment := range result.Comments {
			seen[comment.ID] = true
		}
		for _, comment := range comments {
			if !seen[comment.ID] {
				seen[comment.ID] = true
				result.Comments = append(result.Comments, comment)
			}
		}
		if len(result.Comments) > maxComments {
			return commentLimitError()
		}
		return nil
	})
}

func findComment(comments []model.ReaderComment, id string) int {
	return slices.IndexFunc(comments, func(comment model.ReaderComment) bool { return comment.ID == id })
}

func missingCommentError() error { return fmt.Errorf("%w：找不到该评论。", os.ErrNotExist) }
func commentLimitError() error {
	return fmt.Errorf("%w：单篇文档最多保存 1,000 条评论。", ErrInvalid)
}

func sanitizeComment(comment *model.ReaderComment) error {
	if comment.EndLine == 0 {
		comment.EndLine = comment.StartLine
	}
	if comment.StartLine < 1 || comment.EndLine < comment.StartLine {
		return fmt.Errorf("%w：评论行号无效。", ErrInvalid)
	}
	var err error
	comment.Content, err = cleanCommentContent(comment.Content)
	if err != nil {
		return err
	}
	if _, err := uuid.Parse(comment.ID); err != nil {
		return fmt.Errorf("%w：评论 ID 无效。", ErrInvalid)
	}
	if comment.CreatedAt <= 0 {
		comment.CreatedAt = time.Now().UnixMilli()
	}
	if comment.UpdatedAt < comment.CreatedAt {
		comment.UpdatedAt = comment.CreatedAt
	}
	if comment.Kind != "block" {
		comment.Kind = "selection"
	}
	comment.Quote = clipText(comment.Quote, 4_000)
	comment.LineText = clipText(comment.LineText, 4_000)
	comment.ContextBefore = clipText(comment.ContextBefore, 200)
	comment.ContextAfter = clipText(comment.ContextAfter, 200)
	return nil
}

func cleanCommentContent(content string) (string, error) {
	content = strings.TrimSpace(strings.ReplaceAll(content, "\r", ""))
	if content == "" {
		return "", fmt.Errorf("%w：评论内容不能为空。", ErrInvalid)
	}
	if utf8.RuneCountInString(content) > 20_000 {
		return "", fmt.Errorf("%w：单条评论不能超过 20,000 字。", ErrTooLarge)
	}
	return content, nil
}

func clipText(text string, limit int) string {
	text = strings.ReplaceAll(text, "\r", "")
	for index := range text {
		if limit == 0 {
			return text[:index]
		}
		limit--
	}
	return text
}
