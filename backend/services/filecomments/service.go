package filecomments

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var (
	ErrInvalid   = errors.New("invalid file comment")
	ErrNotFound  = errors.New("file comment not found")
	ErrForbidden = errors.New("only the author can change this file comment")
	ErrConflict  = errors.New("file comment ID already exists")
)

type Service struct {
	repo *repository.FileCommentsRepo
}

func NewService() (*Service, error) {
	repo, err := repository.NewFileCommentsRepo()
	if err != nil {
		return nil, err
	}
	return &Service{repo: repo}, nil
}

func (s *Service) List(path string) ([]model.FileComment, error) {
	return s.repo.List(path)
}

func (s *Service) ClearAuthor(userID string) error {
	return s.repo.ClearAuthor(userID)
}

func (s *Service) DeleteAll(path, userID string, canDeleteOthers bool) ([]model.FileComment, error) {
	return s.repo.Update(path, func(comments []model.FileComment) ([]model.FileComment, bool, error) {
		if !canDeleteOthers && slices.ContainsFunc(comments, func(comment model.FileComment) bool {
			return comment.AuthorID != userID
		}) {
			return nil, false, ErrForbidden
		}
		return nil, len(comments) > 0, nil
	})
}

func (s *Service) Create(path, id, content string, anchor model.FileCommentAnchor, user model.UserView) ([]model.FileComment, error) {
	parsed, err := uuid.Parse(id)
	if err != nil || parsed == uuid.Nil {
		return nil, fmt.Errorf("%w: invalid comment ID", ErrInvalid)
	}
	content, err = normalizeContent(content)
	if err != nil {
		return nil, err
	}
	anchor.Quote = strings.TrimSpace(anchor.Quote)
	if anchor.StartLine < 0 || anchor.EndLine < anchor.StartLine || (anchor.StartLine == 0 && (anchor.EndLine != 0 || anchor.Quote != "")) {
		return nil, fmt.Errorf("%w: invalid line range", ErrInvalid)
	}
	if utf8.RuneCountInString(anchor.Quote) > 600 {
		return nil, fmt.Errorf("%w: quote exceeds 600 characters", ErrInvalid)
	}
	next := model.FileComment{
		FileCommentAnchor: anchor, ID: parsed.String(), Content: content,
		AuthorID: user.ID, AuthorName: user.DisplayName, CreatedAt: time.Now().UTC(),
	}
	return s.repo.Update(path, func(comments []model.FileComment) ([]model.FileComment, bool, error) {
		index := indexOf(comments, next.ID)
		if index >= 0 {
			current := comments[index]
			if current.AuthorID == next.AuthorID && current.Content == next.Content && current.FileCommentAnchor == anchor {
				return comments, false, nil
			}
			return nil, false, ErrConflict
		}
		return append(comments, next), true, nil
	})
}

// Change edits a comment or removes it when content is nil.
func (s *Service) Change(path, id, userID string, content *string) ([]model.FileComment, error) {
	return s.repo.Update(path, func(comments []model.FileComment) ([]model.FileComment, bool, error) {
		index := indexOf(comments, id)
		if index < 0 {
			if content == nil {
				return comments, false, nil
			}
			return nil, false, ErrNotFound
		}
		if comments[index].AuthorID != userID {
			return nil, false, ErrForbidden
		}
		if content == nil {
			return slices.Delete(comments, index, index+1), true, nil
		}
		text, err := normalizeContent(*content)
		if err != nil {
			return nil, false, err
		}
		changed := comments[index].Content != text
		comments[index].Content = text
		return comments, changed, nil
	})
}

func indexOf(comments []model.FileComment, id string) int {
	return slices.IndexFunc(comments, func(comment model.FileComment) bool { return comment.ID == id })
}

func normalizeContent(content string) (string, error) {
	content = strings.TrimSpace(content)
	if content == "" || utf8.RuneCountInString(content) > 4000 {
		return "", fmt.Errorf("%w: comment must contain 1 to 4000 characters", ErrInvalid)
	}
	return content, nil
}
