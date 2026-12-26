package environments

import (
	"context"
	"slices"

	"github.com/fanlv/sophia/backend/pkg/daemon"
)

func (s *Service) QueueCleanup(id, jobID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.state.Records[id]
	if !ok || record.Status == "revoked" || slices.Contains(record.CleanupJobs, jobID) {
		return nil
	}
	record.CleanupJobs = append(slices.Clone(record.CleanupJobs), jobID)
	return s.saveRecord(id, record)
}

func (s *Service) CleanPendingJobs(ctx context.Context) error {
	s.mu.Lock()
	type cleanup struct{ environment, job string }
	var pending []cleanup
	for id, record := range s.state.Records {
		if record.Status != "" || s.peers[id] == nil {
			continue
		}
		for _, jobID := range record.CleanupJobs {
			pending = append(pending, cleanup{id, jobID})
			if len(pending) >= 16 {
				break
			}
		}
		if len(pending) >= 16 {
			break
		}
	}
	s.mu.Unlock()
	for _, task := range pending {
		if err := s.Call(ctx, task.environment, daemon.Request{Operation: daemon.OpCleanupJob, Path: task.job}, nil); err != nil {
			return err
		}
		s.mu.Lock()
		record, found := s.state.Records[task.environment]
		if !found || !slices.Contains(record.CleanupJobs, task.job) {
			s.mu.Unlock()
			continue
		}
		record.CleanupJobs = slices.DeleteFunc(slices.Clone(record.CleanupJobs), func(value string) bool { return value == task.job })
		err := s.saveRecord(task.environment, record)
		s.mu.Unlock()
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) ActiveOperations(id string) map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := make(map[string]int)
	for _, call := range s.active {
		if call.environmentID == id {
			result[call.operation]++
		}
	}
	for _, call := range s.resumable {
		if call.environmentID == id {
			result[daemon.OpACP]++
		}
	}
	return result
}
