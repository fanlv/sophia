package model

type ReaderRoot struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type ReaderComment struct {
	ID            string `json:"id"`
	StartLine     int    `json:"startLine"`
	EndLine       int    `json:"endLine"`
	Quote         string `json:"quote"`
	LineText      string `json:"lineText"`
	Kind          string `json:"kind"`
	ContextBefore string `json:"contextBefore"`
	ContextAfter  string `json:"contextAfter"`
	Content       string `json:"content"`
	CreatedAt     int64  `json:"createdAt"`
	UpdatedAt     int64  `json:"updatedAt"`
}
