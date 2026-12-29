package model

import "time"

type FileCommentAnchor struct {
	StartLine     int    `json:"startLine,omitempty"`
	EndLine       int    `json:"endLine,omitempty"`
	Quote         string `json:"quote,omitempty"`
	Kind          string `json:"kind,omitempty"`
	LineText      string `json:"lineText,omitempty"`
	ContextBefore string `json:"contextBefore,omitempty"`
	ContextAfter  string `json:"contextAfter,omitempty"`
}

type FileComment struct {
	FileCommentAnchor
	ID         string    `json:"id"`
	Content    string    `json:"content"`
	AuthorID   string    `json:"authorId"`
	AuthorName string    `json:"authorName"`
	CreatedAt  time.Time `json:"createdAt"`
}
