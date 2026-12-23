package auth

import (
	"errors"
	"fmt"
	"maps"
	"time"
)

// DeleteUser revokes access first, then purges account data before releasing
// the username. The deleted record keeps a failed or interrupted purge retryable.
func (s *Service) DeleteUser(id string, version int64, purgeAccountData func() error) error {
	if err := s.prepareUserDeletion(id, version); err != nil {
		return err
	}
	if err := purgeAccountData(); err != nil {
		return fmt.Errorf("purge account data: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.revokeUserSessionsLocked(id, ""); err != nil {
		return fmt.Errorf("delete user sessions: %w", err)
	}
	if err := s.repo.DeleteUserTOTPRecoveryGrants(id); err != nil {
		return fmt.Errorf("delete user recovery grants: %w", err)
	}
	if err := s.repo.DeleteUserAudit(id); err != nil {
		return fmt.Errorf("delete user authentication history: %w", err)
	}
	if err := s.clearUserAttributionLocked(id); err != nil {
		return fmt.Errorf("clear user attribution: %w", err)
	}
	if err := s.repo.DeleteUser(id); err != nil {
		return fmt.Errorf("delete user record: %w", err)
	}
	delete(s.users, id)
	return nil
}

func (s *Service) prepareUserDeletion(id string, version int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.requireReadyLocked(); err != nil {
		return err
	}
	user := s.users[id]
	if user == nil {
		return ErrNotFound
	}
	if version != user.Version {
		return ErrConflict
	}
	next := *user
	next.Status = UserStatusDeleted
	next.PasswordHash = ""
	next.TOTP = nil
	next.RoleIDs = nil
	next.UpdatedAt = time.Now().UTC()
	if !s.hasActiveAdminAfterLocked(&next) {
		return errors.New("at least one active administrator is required")
	}
	// Keep the version so the same request can retry an incomplete purge.
	if err := s.repo.SaveUser(&next); err != nil {
		return fmt.Errorf("prepare user deletion: %w", err)
	}
	s.users[id] = &next
	maps.DeleteFunc(s.totpChallenges, func(_ string, pending *pendingTOTP) bool { return pending.userID == id })
	maps.DeleteFunc(s.auditSamples.seen, func(source auditSource, _ struct{}) bool { return source.userID == id })
	delete(s.loginFailures, loginAccountFailureKey(user.Username))
	delete(s.loginFailures, "totp:"+loginAccountFailureKey(id))
	return nil
}

func (s *Service) clearUserAttributionLocked(id string) error {
	for otherID, user := range s.users {
		if otherID == id || (user.CreatedBy != id && user.UpdatedBy != id) {
			continue
		}
		next := *user
		clearAttribution(id, &next.CreatedBy, &next.UpdatedBy)
		if err := s.repo.SaveUser(&next); err != nil {
			return err
		}
		s.users[otherID] = &next
	}
	for roleID, role := range s.roles {
		if role.CreatedBy != id && role.UpdatedBy != id {
			continue
		}
		next := *role
		clearAttribution(id, &next.CreatedBy, &next.UpdatedBy)
		if err := s.repo.SaveRole(&next); err != nil {
			return err
		}
		s.roles[roleID] = &next
	}
	return nil
}

func clearAttribution(id string, createdBy, updatedBy *string) {
	if *createdBy == id {
		*createdBy = ""
	}
	if *updatedBy == id {
		*updatedBy = ""
	}
}
