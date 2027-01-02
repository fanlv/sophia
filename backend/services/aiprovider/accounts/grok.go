package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/fanlv/sophia/backend/types/model"
)

var grokUsageHelp = regexp.MustCompile(`(?m)^[ \t]+usage(?:[ \t]|$)`)

func (s *Service) GrokUsage(ctx context.Context) (model.AIProviderAccountUsageResponse, error) {
	result := model.AIProviderAccountUsageResponse{Windows: []model.AIProviderAccountUsageWindow{}}
	program, err := executil.LookPath("grok")
	if err != nil {
		return result, fmt.Errorf("%w: install Grok CLI on the server: %v", ErrInvalid, err)
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	env := s.EnvironmentFor("grok", model.ProxyUsage)
	help, err := runUsageCommand(ctx, program, env, "--no-auto-update", "--help")
	if err != nil {
		return result, fmt.Errorf("grok --help: %w", err)
	}
	if !grokUsageHelp.Match(help) {
		return result, fmt.Errorf("the installed Grok CLI does not list the usage subcommand")
	}
	stdout, err := runUsageCommand(ctx, program, env, "--no-auto-update", "usage", "--json")
	if err != nil {
		return result, fmt.Errorf("grok usage --json: %w; sign in to a Grok Build CLI that supports the usage subcommand", err)
	}
	var report struct {
		Status      string
		Plan        string
		Period      string
		UsedPercent *float64
		ResetsAt    time.Time
	}
	first, last := bytes.IndexByte(stdout, '{'), bytes.LastIndexByte(stdout, '}')
	if first < 0 || last <= first {
		return result, fmt.Errorf("Grok CLI returned no JSON usage report")
	}
	if err := json.Unmarshal(stdout[first:last+1], &report); err != nil {
		return result, fmt.Errorf("parse Grok CLI usage: %w", err)
	}
	if report.Status != "ok" || report.UsedPercent == nil {
		return result, fmt.Errorf("Grok CLI did not report a usage quota")
	}
	window := model.UsageWindow{UsedPercent: min(100, max(0, *report.UsedPercent))}
	switch strings.ToLower(strings.TrimSpace(report.Period)) {
	case "weekly":
		window.LimitWindowSeconds = weekSeconds
	case "monthly":
		window.LimitWindowSeconds = 30 * 24 * hourSeconds
	}
	now := time.Now()
	if report.ResetsAt.Unix() > 0 {
		window.ResetAt = report.ResetsAt.Unix()
		window.ResetAfterSeconds = max(0, int64(report.ResetsAt.Sub(now).Seconds()))
	}
	result.Identity, _ = currentIdentity(ctx, "grok", env)
	result.Identity.Plan = report.Plan
	result.AddWindow("", &window)
	result.CheckedAt = now.UnixMilli()
	return result, nil
}
