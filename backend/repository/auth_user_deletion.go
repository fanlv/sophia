package repository

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/fanlv/sophia/backend/types/model"
)

func (r *AuthRepo) DeleteUserTOTPRecoveryGrants(userID string) error {
	dir := r.totpRecoveryDir()
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		file := filepath.Join(dir, entry.Name())
		grant, err := readJSONFile[model.TOTPRecoveryGrant](file)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if grant.UserID == userID {
			if err := os.Remove(file); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	return nil
}

// DeleteUserAudit removes the user's entries from the daily authentication
// logs. The caller serializes it with audit appends.
func (r *AuthRepo) DeleteUserAudit(userID string) error {
	entries, err := os.ReadDir(r.auditDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".jsonl" {
			continue
		}
		file := filepath.Join(r.auditDir, entry.Name())
		if err := deleteUserAuditEntries(file, userID); err != nil {
			return err
		}
	}
	return nil
}

func deleteUserAuditEntries(file, userID string) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	id := []byte(userID)
	remaining := data[:0]
	for line := range bytes.SplitAfterSeq(data, []byte("\n")) {
		if bytes.Contains(line, id) {
			var event model.AuthAuditEvent
			if err := json.Unmarshal(line, &event); err != nil {
				return fmt.Errorf("parse %s: %w", file, err)
			}
			if event.UserID == userID {
				continue
			}
		}
		remaining = append(remaining, line...)
	}
	if len(remaining) == len(data) {
		return nil
	}
	if len(remaining) == 0 {
		return os.Remove(file)
	}
	return AtomicWriteFile(file, remaining, 0o600)
}
