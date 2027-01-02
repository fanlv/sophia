package session

import (
	"errors"

	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
)

var ErrFavoriteSessionNotFound = errors.New("session not found for job")

type Favorites struct {
	repo   *repository.SessionFavoritesRepo
	getJob func(string) (*model.Job, bool)
}

func NewFavorites(getJob func(string) (*model.Job, bool)) (*Favorites, error) {
	repo, err := repository.NewSessionFavoritesRepo()
	if err != nil {
		return nil, err
	}
	return &Favorites{repo: repo, getJob: getJob}, nil
}

func (s *Favorites) List(userID string) ([]model.SessionFavorite, error) {
	refs, err := s.repo.List(userID)
	if err != nil {
		return nil, err
	}
	return s.resolve(refs), nil
}

func (s *Favorites) Set(userID string, ref model.SessionFavoriteRef, favorite bool) ([]model.SessionFavorite, error) {
	if favorite && s.jobFor(ref) == nil {
		return nil, ErrFavoriteSessionNotFound
	}
	refs, err := s.repo.Set(userID, ref, favorite)
	if err != nil {
		return nil, err
	}
	return s.resolve(refs), nil
}

func (s *Favorites) DeleteUserData(userID string) error {
	return s.repo.DeleteUserData(userID)
}

func (s *Favorites) jobFor(ref model.SessionFavoriteRef) *model.Job {
	j, ok := s.getJob(ref.JobID)
	if !ok || j.Deleted || !j.HasSession(ref.SessionID) {
		return nil
	}
	return j
}

func (s *Favorites) resolve(refs []model.SessionFavoriteRef) []model.SessionFavorite {
	favorites := make([]model.SessionFavorite, 0, len(refs))
	for _, ref := range refs {
		if j := s.jobFor(ref); j != nil {
			favorites = append(favorites, model.SessionFavorite{
				SessionFavoriteRef: ref,
				EnvironmentID:      model.ExecutionEnvironmentID(j.EnvironmentID),
				Title:              j.Title,
				AgentID:            j.AgentID,
				AgentName:          j.Agent.Name,
				Mode:               j.Mode,
				UpdatedAt:          j.UpdatedAt.UnixMilli(),
			})
		}
	}
	return favorites
}
