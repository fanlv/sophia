package model

type TerminalSize struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}

func (s TerminalSize) Valid() bool {
	return s.Cols >= 2 && s.Cols <= 512 && s.Rows >= 1 && s.Rows <= 256
}

type TerminalPrepareRequest struct {
	JobID         string `json:"jobId,omitempty"`
	AgentID       string `json:"agentId,omitempty"`
	EnvironmentID string `json:"environmentId,omitempty"`
	Workdir       string `json:"workdir,omitempty"`
	TerminalSize
}

type TerminalPrepareResponse struct {
	ID            string `json:"id"`
	Workdir       string `json:"workdir"`
	EnvironmentID string `json:"environmentId,omitempty"`
}
