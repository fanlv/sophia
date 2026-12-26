package model

type ProjectConventionVersion struct {
	Number  uint64 `json:"number"`
	Body    string `json:"body"`
	Created int64  `json:"created"`
}

type ProjectConvention struct {
	ID       string                     `json:"id"`
	Name     string                     `json:"name"`
	Versions []ProjectConventionVersion `json:"versions"`
}

type ProjectConventionLink struct {
	ConventionID  string `json:"conventionId"`
	EnvironmentID string `json:"environmentId"`
	Directory     string `json:"directory"`
	Path          string `json:"path,omitempty"`
	FileMode      bool   `json:"fileMode,omitempty"`
	FileBranch    string `json:"fileBranch,omitempty"`
	BlockDigest   string `json:"blockDigest,omitempty"`
	Applied       uint64 `json:"appliedVersion,omitempty"`
	Status        string `json:"status,omitempty"`
	Error         string `json:"error,omitempty"`
	Owner         string `json:"owner,omitempty"`
}

type ProjectConventionSnapshot struct {
	ID            string `json:"id"`
	Version       uint64 `json:"version"`
	FileDirectory string `json:"fileDirectory,omitempty"`
	FilePath      string `json:"filePath,omitempty"`
	FileBranch    string `json:"fileBranch,omitempty"`
}
