package model

import "errors"

const LocalEnvironmentID = "local"

var ErrExecutionUnconfirmed = errors.New("execution result unconfirmed")

// ExecutionEnvironmentID resolves records written before remote execution existed.
func ExecutionEnvironmentID(id string) string {
	if id == "" {
		return LocalEnvironmentID
	}
	return id
}

type ExecutionEnvironmentEvent struct {
	At   int64  `json:"at"`
	Kind string `json:"kind"`
}

type ExecutionEnvironment struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Icon         string   `json:"icon,omitempty"`
	DefaultIcon  string   `json:"defaultIcon,omitempty"`
	Hostname     string   `json:"hostname,omitempty"`
	PeerIP       string   `json:"peerIp,omitempty"`
	OS           string   `json:"os,omitempty"`
	Arch         string   `json:"arch,omitempty"`
	User         string   `json:"user,omitempty"`
	Version      string   `json:"version,omitempty"`
	Status       string   `json:"status"`
	LastSeen     int64    `json:"lastSeen,omitempty"`
	Roots        []string `json:"roots,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	CanExecute   bool     `json:"canExecute"`
}
