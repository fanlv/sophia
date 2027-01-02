package model

import "strings"

const (
	ManusSandboxMode = "sandbox"
	ManusSandboxName = "Manus Sandbox"
)

// ManusEnvironmentName shortens device names advertised by manus-acp.
func ManusEnvironmentName(name string) string {
	if device, ok := strings.CutPrefix(name, "Desktop · "); ok {
		host, directory, _ := strings.Cut(device, " · ")
		directory = strings.TrimRight(directory, `/\`)
		folder := directory[strings.LastIndexAny(directory, `/\`)+1:]
		if folder != "" {
			return host + " • " + folder
		}
		return host
	}
	if host, ok := strings.CutPrefix(name, "Cloud Computer · "); ok {
		return host
	}
	if strings.HasPrefix(name, "Manus · ") && strings.HasSuffix(name, " (unavailable)") {
		return ""
	}
	return name
}

type ManusPlanEntry struct {
	Content string `json:"content"`
	Status  string `json:"status"`
}

type ManusProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ManusConfirmation struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Description string   `json:"description,omitempty"`
	Command     string   `json:"command,omitempty"`
	Directory   string   `json:"directory,omitempty"`
	URL         string   `json:"url"`
	Options     []string `json:"options,omitempty"`
	Multiple    bool     `json:"multiple,omitempty"`
}

type ManusDecision struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Text   string `json:"text,omitempty"`
}
