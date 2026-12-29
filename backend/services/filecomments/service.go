package filecomments

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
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
	repo   *repository.FileCommentsRepo
	undoMu sync.Mutex
	undo   map[undoTarget]clearSnapshot
}

type undoTarget struct{ path, userID string }

type clearSnapshot struct {
	token    string
	comments []model.FileComment
}

func NewService() (*Service, error) {
	repo, err := repository.NewFileCommentsRepo()
	if err != nil {
		return nil, err
	}
	return &Service{repo: repo, undo: make(map[undoTarget]clearSnapshot)}, nil
}

func (s *Service) List(path string) ([]model.FileComment, error) {
	return s.repo.List(path)
}

func (s *Service) ClearAuthor(userID string) error {
	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	if err := s.repo.ClearAuthor(userID); err != nil {
		return err
	}
	for target, snapshot := range s.undo {
		if target.userID == userID {
			delete(s.undo, target)
			continue
		}
		for i := range snapshot.comments {
			if snapshot.comments[i].AuthorID == userID {
				snapshot.comments[i].AuthorID = ""
				snapshot.comments[i].AuthorName = ""
			}
		}
	}
	return nil
}

func (s *Service) DeleteAll(path, userID string, canDeleteOthers, undoable bool) ([]model.FileComment, string, error) {
	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	var removed []model.FileComment
	comments, err := s.repo.Update(path, func(comments []model.FileComment) ([]model.FileComment, bool, error) {
		if !canDeleteOthers && slices.ContainsFunc(comments, func(comment model.FileComment) bool {
			return comment.AuthorID != userID
		}) {
			return nil, false, ErrForbidden
		}
		removed = comments
		return nil, len(comments) > 0, nil
	})
	if err != nil || len(removed) == 0 {
		return comments, "", err
	}
	target := undoTarget{path, userID}
	if !undoable {
		delete(s.undo, target)
		return comments, "", nil
	}
	token := uuid.NewString()
	s.undo[target] = clearSnapshot{token: token, comments: removed}
	time.AfterFunc(time.Minute, func() {
		s.undoMu.Lock()
		defer s.undoMu.Unlock()
		if s.undo[target].token == token {
			delete(s.undo, target)
		}
	})
	return comments, token, nil
}

func (s *Service) Restore(path, userID, token string, canDeleteOthers bool) ([]model.FileComment, error) {
	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	target := undoTarget{path, userID}
	snapshot, ok := s.undo[target]
	if !ok || snapshot.token != token {
		return nil, ErrNotFound
	}
	if !canDeleteOthers && slices.ContainsFunc(snapshot.comments, func(comment model.FileComment) bool { return comment.AuthorID != userID }) {
		return nil, ErrForbidden
	}
	comments, err := s.repo.Update(path, func(comments []model.FileComment) ([]model.FileComment, bool, error) {
		previous := len(comments)
		for _, comment := range snapshot.comments {
			if indexOf(comments, comment.ID) < 0 {
				comments = append(comments, comment)
			}
		}
		return comments, len(comments) != previous, nil
	})
	if err == nil {
		delete(s.undo, target)
	}
	return comments, err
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
	if utf8.RuneCountInString(anchor.Quote) > 1200 {
		return nil, fmt.Errorf("%w: quote exceeds 1200 characters", ErrInvalid)
	}
	if utf8.RuneCountInString(anchor.LineText) > 800 || utf8.RuneCountInString(anchor.ContextBefore) > 200 || utf8.RuneCountInString(anchor.ContextAfter) > 200 {
		return nil, fmt.Errorf("%w: comment context is too long", ErrInvalid)
	}
	switch anchor.Kind {
	case "", "document", "line", "block", "selection":
	default:
		return nil, fmt.Errorf("%w: invalid anchor kind", ErrInvalid)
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
