package model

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
