package taskpush

import (
	"errors"
	"fmt"
	"maps"

	"github.com/fanlv/sophia/backend/types/model"
)

// DeleteUserData runs after authentication has disabled the account. Take the
// delivery locks so the worker finishes any in-flight sends and queue writes.
func (s *Service) DeleteUserData(userID string) error {
	if err := errors.Join(s.messagesErr, s.repoErr); err != nil {
		return err
	}
	s.messagesMu.Lock()
	defer s.messagesMu.Unlock()
	s.managementMu.Lock()
	defer s.managementMu.Unlock()

	s.mu.Lock()
	maps.DeleteFunc(s.observed, func(_ string, event model.TaskPushEvent) bool { return event.UserID == userID })
	s.mu.Unlock()

	err := s.repo.Update(func(state *model.PushState) bool {
		before := len(state.Devices) + len(state.Dispatches)
		maps.DeleteFunc(state.Devices, func(_ string, device model.PushDevice) bool { return device.UserID == userID })
		maps.DeleteFunc(state.Dispatches, func(_ string, dispatch model.PushDispatch) bool { return dispatch.Event.UserID == userID })
		return before != len(state.Devices)+len(state.Dispatches)
	})
	if err != nil {
		return fmt.Errorf("delete user push registrations and deliveries: %w", err)
	}
	if err := s.messages.DeleteUserMessages(userID); err != nil {
		return fmt.Errorf("delete user push messages: %w", err)
	}
	s.messageIndex.mu.Lock()
	s.messageIndex.changed(userID)
	s.messageIndex.mu.Unlock()
	return nil
}
