package session

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/fanlv/sophia/backend/types/chatmessage"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/fanlv/sophia/backend/types/msgextra"
)

// HistoryMessageContent projects the text and attachments displayed in a conversation.
func HistoryMessageContent(msg *chatmessage.Message) (string, []string, []model.FileAttachment) {
	content := msg.Content
	var imageUrls []string
	var fileAttachments []model.FileAttachment

	// Extract text content and image URLs from UserInputMultiContent (multimodal user input)
	if len(msg.UserInputMultiContent) > 0 {
		var textParts []string
		for _, part := range msg.UserInputMultiContent {
			switch part.Type {
			case chatmessage.TextPart:
				if part.Text != "" {
					textParts = append(textParts, part.Text)
				}
			case chatmessage.ImagePart:
				if part.Image != nil {
					if lp, ok := part.Image.Extra[msgextra.KeyLocalPath].(string); ok && lp != "" {
						imageUrls = append(imageUrls, lp)
					} else if part.Image.URL != nil && *part.Image.URL != "" {
						imageUrls = append(imageUrls, *part.Image.URL)
					} else if part.Image.Base64Data != nil && *part.Image.Base64Data != "" {
						mimeType := part.Image.MIMEType
						if mimeType == "" {
							mimeType = "image/png"
						}
						imageUrls = append(imageUrls, fmt.Sprintf("data:%s;base64,%s", mimeType, *part.Image.Base64Data))
					}
				}
			case chatmessage.FilePart:
				if part.File != nil {
					path := ""
					if lp, ok := part.File.Extra[msgextra.KeyLocalPath].(string); ok {
						path = lp
					} else if part.File.URL != nil {
						path = *part.File.URL
					}
					if path != "" {
						fileAttachments = append(fileAttachments, model.FileAttachment{
							Path: path, Name: part.File.Name, MIMEType: part.File.MIMEType,
							Size: HistoryInt64(part.File.Extra[msgextra.KeyFileSize]),
						})
					}
				}
			}
		}
		if len(textParts) > 0 {
			content = strings.Join(textParts, "\n")
		}
	} else if msg.Role == chatmessage.User {
		content, imageUrls = extractHistoryLocalImageURLs(content)
	}
	if msg.Extra != nil {
		if rawAttachments, ok := msg.Extra[msgextra.KeyFileAttachments]; ok {
			fileAttachments = decodeHistoryFileAttachments(rawAttachments)
		}
		if original, ok := msg.Extra[msgextra.KeyOriginalUserContent].(string); ok {
			content = original
		} else {
			content = stripAttachmentPromptPrefix(content, fileAttachments)
		}
	}

	return content, imageUrls, fileAttachments
}

func decodeHistoryFileAttachments(value any) []model.FileAttachment {
	if value == nil {
		return nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var attachments []model.FileAttachment
	if err := json.Unmarshal(data, &attachments); err != nil {
		return nil
	}
	return attachments
}

func stripAttachmentPromptPrefix(content string, attachments []model.FileAttachment) string {
	if content == "" || len(attachments) == 0 {
		return content
	}
	remaining := content
	for _, attachment := range attachments {
		line := model.RequestMessage{FileAttachments: []model.FileAttachment{attachment}}.FileAttachmentPromptPrefix()
		if !strings.HasPrefix(remaining, line) {
			return content
		}
		remaining = strings.TrimPrefix(remaining, line)
	}
	return remaining
}

// extractHistoryLocalImageURLs reconstructs imageUrls from the leading markdown
// image lines Sophia prepends to persisted user messages. Parsing whole prefix
// lines (instead of stopping at the first ')') preserves valid POSIX paths that
// contain parentheses and avoids stripping user-authored inline markdown later
// in the message. Remote / placeholder / relative tags remain visible text.
func extractHistoryLocalImageURLs(content string) (string, []string) {
	if content == "" {
		return "", nil
	}

	lines := strings.Split(content, "\n")
	cleanedLines := make([]string, 0, len(lines))
	imageUrls := make([]string, 0)
	readingImagePrefix := true
	const prefix = "![image]("
	for _, line := range lines {
		if readingImagePrefix && strings.HasPrefix(line, prefix) && strings.HasSuffix(line, ")") {
			path := line[len(prefix) : len(line)-1]
			if filepath.IsAbs(path) {
				imageUrls = append(imageUrls, path)
				continue
			}
		}

		readingImagePrefix = false
		cleanedLines = append(cleanedLines, line)
	}

	return strings.Join(cleanedLines, "\n"), imageUrls
}

// HistoryInt64 extracts an int64 from a value that may be stored as float64
// (JSON round-trip via map[string]any) or as int64 (in-memory).
func HistoryInt64(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case float64:
		return int64(n)
	case int:
		return int64(n)
	default:
		return 0
	}
}
