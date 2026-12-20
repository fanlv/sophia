package repository

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"

	"github.com/fanlv/sophia/backend/types/path"
)

// HandoffPromptIndex lists recorded prompts without reading their contents.
type HandoffPromptIndex map[string]struct{}

func (index HandoffPromptIndex) Contains(messageID string) bool {
	if len(index) == 0 || messageID == "" {
		return false
	}
	_, ok := index[handoffPromptFileName(messageID)]
	return ok
}

func handoffPromptDir(jobID, sessionID string) (string, error) {
	if err := validateID(jobID); err != nil {
		return "", err
	}
	if err := validateSessionID(sessionID); err != nil {
		return "", err
	}
	// Keep prompt captures outside the attachments tree served by public Job links.
	return filepath.Join(path.LocalJobDir(jobID), "handoff-prompts", sessionID), nil
}

func handoffPromptFileName(messageID string) string {
	sum := sha256.Sum256([]byte(messageID))
	return hex.EncodeToString(sum[:]) + ".txt"
}

func SaveHandoffPrompt(jobID, sessionID, messageID, prompt string) error {
	dir, err := handoffPromptDir(jobID, sessionID)
	if err != nil {
		return err
	}
	return AtomicWriteFile(filepath.Join(dir, handoffPromptFileName(messageID)), []byte(prompt), 0600)
}

func LoadHandoffPrompt(jobID, sessionID, messageID string) (string, error) {
	dir, err := handoffPromptDir(jobID, sessionID)
	if err != nil {
		return "", err
	}
	prompt, err := os.ReadFile(filepath.Join(dir, handoffPromptFileName(messageID)))
	return string(prompt), err
}

func ListHandoffPrompts(jobID, sessionID string) (HandoffPromptIndex, error) {
	dir, err := handoffPromptDir(jobID, sessionID)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	index := make(HandoffPromptIndex, len(entries))
	for _, entry := range entries {
		if entry.Type().IsRegular() {
			index[entry.Name()] = struct{}{}
		}
	}
	return index, nil
}
