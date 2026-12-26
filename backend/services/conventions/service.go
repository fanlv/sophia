package conventions

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/fanlv/sophia/backend/pkg/conventionfile"
	"github.com/fanlv/sophia/backend/repository"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
)

var (
	ErrConflict = errors.New("project convention conflict")
	ErrInvalid  = errors.New("invalid project convention")
	ErrNotFound = errors.New("project convention not found")
)

type Service struct {
	mu   sync.Mutex
	repo *repository.ProjectConventions
}

func New() (*Service, error) {
	repo, err := repository.NewProjectConventions()
	if err != nil {
		return nil, err
	}
	return &Service{repo: repo}, nil
}

func (s *Service) List() ([]model.ProjectConvention, []model.ProjectConventionLink, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	docs, err := s.repo.Documents()
	if err != nil {
		return nil, nil, err
	}
	links, err := s.repo.Links()
	return docs, links, err
}

func (s *Service) Publish(id, name, body string, expected uint64) (model.ProjectConvention, error) {
	name = strings.TrimSpace(name)
	if len(name) == 0 || len(name) > 240 || len(body) > 128<<10 || !conventionfile.CheckBody(body) {
		return model.ProjectConvention{}, fmt.Errorf("%w: a name of at most 240 bytes and Markdown of at most 128 KiB without Sophia managed markers are required", ErrInvalid)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	docs, err := s.repo.Documents()
	if err != nil {
		return model.ProjectConvention{}, err
	}
	i := slices.IndexFunc(docs, func(doc model.ProjectConvention) bool { return doc.ID == id })
	if id == "" {
		if expected != 0 {
			return model.ProjectConvention{}, fmt.Errorf("%w: a new convention must start at version 0", ErrConflict)
		}
		i = len(docs)
		docs = append(docs, model.ProjectConvention{ID: uuid.NewString()})
	} else if i < 0 {
		return model.ProjectConvention{}, ErrNotFound
	}
	doc := &docs[i]
	version := latest(*doc)
	if version.Number != expected {
		return *doc, fmt.Errorf("%w: expected version %d, current version %d", ErrConflict, expected, version.Number)
	}
	if version.Number > 0 && doc.Name == name && version.Body == body {
		return *doc, nil
	}
	doc.Name = name
	doc.Versions = append(doc.Versions, model.ProjectConventionVersion{
		Number: expected + 1, Body: body, Created: time.Now().UnixMilli(),
	})
	return *doc, s.repo.SaveDocuments(docs)
}

func (s *Service) SetLink(link model.ProjectConventionLink, remove bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	docs, err := s.repo.Documents()
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(docs, func(doc model.ProjectConvention) bool { return doc.ID == link.ConventionID }) {
		return ErrNotFound
	}
	links, err := s.repo.Links()
	if err != nil {
		return err
	}
	i := slices.IndexFunc(links, func(old model.ProjectConventionLink) bool {
		return old.EnvironmentID == link.EnvironmentID && (old.Directory == link.Directory || old.Path == link.Path)
	})
	switch {
	case i >= 0 && links[i].ConventionID != link.ConventionID:
		return fmt.Errorf("%w: %s in %s already has a project convention", ErrConflict, link.Directory, link.EnvironmentID)
	case remove && i >= 0:
		links = slices.Delete(links, i, i+1)
	case !remove && i < 0:
		links = append(links, link)
	default:
		return nil
	}
	return s.repo.SaveLinks(links)
}

func (s *Service) HasLinks(environmentID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	links, err := s.repo.Links()
	return slices.ContainsFunc(links, func(link model.ProjectConventionLink) bool { return link.EnvironmentID == environmentID }), err
}

func (s *Service) Resolve(environmentID, directory string) (*model.ProjectConventionSnapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	links, err := s.repo.Links()
	if err != nil {
		return nil, err
	}
	var match model.ProjectConventionLink
	for _, link := range links {
		if link.EnvironmentID != environmentID || len(link.Directory) <= len(match.Directory) {
			continue
		}
		rel, err := filepath.Rel(link.Directory, directory)
		if err == nil && filepath.IsLocal(rel) {
			match = link
		}
	}
	if match.ConventionID == "" {
		return nil, nil
	}
	docs, err := s.repo.Documents()
	if err != nil {
		return nil, err
	}
	for _, doc := range docs {
		if doc.ID == match.ConventionID {
			snapshot := model.ProjectConventionSnapshot{ID: doc.ID, Version: latest(doc).Number}
			if match.FileMode {
				snapshot.FileDirectory = match.Directory
				snapshot.FilePath = firstPath(match)
				snapshot.FileBranch = match.FileBranch
			}
			return &snapshot, nil
		}
	}
	return nil, fmt.Errorf("%w: %s for %s in %s", ErrNotFound, match.ConventionID, match.Directory, match.EnvironmentID)
}

func (s *Service) Body(snapshot *model.ProjectConventionSnapshot) (string, error) {
	if snapshot == nil {
		return "", nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	docs, err := s.repo.Documents()
	if err != nil {
		return "", err
	}
	for _, doc := range docs {
		if doc.ID != snapshot.ID {
			continue
		}
		for _, version := range doc.Versions {
			if version.Number == snapshot.Version {
				return version.Body, nil
			}
		}
	}
	return "", fmt.Errorf("%w: %s version %d", ErrNotFound, snapshot.ID, snapshot.Version)
}

func latest(doc model.ProjectConvention) model.ProjectConventionVersion {
	if len(doc.Versions) == 0 {
		return model.ProjectConventionVersion{}
	}
	return doc.Versions[len(doc.Versions)-1]
}

func firstPath(link model.ProjectConventionLink) string {
	if link.Path != "" {
		return link.Path
	}
	return link.Directory
}

func (s *Service) SaveFileState(link model.ProjectConventionLink) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	links, err := s.repo.Links()
	if err != nil {
		return err
	}
	for i, previous := range links {
		if previous.ConventionID == link.ConventionID && previous.EnvironmentID == link.EnvironmentID && previous.Directory == link.Directory {
			if previous == link {
				return nil
			}
			links[i] = link
			return s.repo.SaveLinks(links)
		}
	}
	return ErrNotFound
}
