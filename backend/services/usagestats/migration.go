package usagestats

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

// MigrateStoredUsage removes execution environment IDs and fills in missing
// agent names in existing month files. Record calls and disk flushes are
// serialized with the migration so an older snapshot cannot overwrite it.
func (s *service) MigrateStoredUsage(ctx context.Context) error {
	s.recordMu.Lock()
	defer s.recordMu.Unlock()

	s.store.flushMu.Lock()
	defer s.store.flushMu.Unlock()

	keys, err := listExistingMonthKeys()
	if err != nil {
		return fmt.Errorf("list usage stats months: %w", err)
	}
	s.store.mu.Lock()
	seen := make(map[string]struct{}, len(keys)+len(s.store.months))
	for _, key := range keys {
		seen[key] = struct{}{}
	}
	for key := range s.store.months {
		if _, ok := seen[key]; !ok {
			keys = append(keys, key)
			seen[key] = struct{}{}
		}
	}
	s.store.mu.Unlock()
	sort.Strings(keys)

	resolvedNames := make(map[string]string)
	var failures []string
	for _, key := range keys {
		s.store.mu.Lock()
		mf, loadErr := s.store.loadMonthLocked(ctx, key)
		if loadErr != nil {
			s.store.mu.Unlock()
			failures = append(failures, fmt.Sprintf("load month %s: %v", key, loadErr))
			continue
		}
		clearedEnvironments := clearLegacyEnvironments(mf)
		backfilledNames := backfillMonthAgentNames(mf, s.agentName, resolvedNames)
		if !clearedEnvironments && !backfilledNames {
			s.store.mu.Unlock()
			continue
		}
		snapshot := cloneMonthFile(mf)
		s.store.mu.Unlock()
		if writeErr := s.store.writeMonthFile(ctx, key, snapshot); writeErr != nil {
			failures = append(failures, fmt.Sprintf("write month %s: %v", key, writeErr))
			s.store.mu.Lock()
			s.store.markDirtyLocked(key)
			s.store.mu.Unlock()
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("migrate usage stats: %s", strings.Join(failures, "; "))
	}
	return nil
}

func clearLegacyEnvironments(mf *MonthFile) bool {
	changed := false
	for _, days := range mf.Agents {
		for _, day := range days {
			if day == nil {
				continue
			}
			for i := range day.Usage {
				entry := &day.Usage[i]
				if entry.LegacyEnvironmentID != "" {
					entry.LegacyEnvironmentID = ""
					changed = true
				}
			}
		}
	}
	return changed
}

func backfillMonthAgentNames(mf *MonthFile, resolve func(string) string, cache map[string]string) bool {
	if mf == nil || resolve == nil {
		return false
	}
	changed := false
	for agentID, days := range mf.Agents {
		agentName, resolved := cache[agentID]
		if !resolved {
			agentName = strings.TrimSpace(resolve(agentID))
			cache[agentID] = agentName
		}
		if agentName == "" {
			continue
		}
		for _, day := range days {
			if day == nil || strings.TrimSpace(day.AgentName) != "" {
				continue
			}
			day.AgentName = agentName
			changed = true
		}
	}
	return changed
}
