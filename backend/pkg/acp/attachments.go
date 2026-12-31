package acp

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"strings"

	acpsdk "github.com/caelis-labs/acp-go-sdk"
	"github.com/fanlv/sophia/backend/types/model"
)

// PromptFile is transient. Never put embedded bytes in message history or logs.
type PromptFile struct {
	model.FileAttachment
	Data []byte
}

func (c *Conn) SupportsPromptExtension(name string) bool {
	return string(c.promptCapabilities.Meta[name]) == "true"
}

func (c *Conn) promptBlocks(text string, files []PromptFile) ([]acpsdk.ContentBlock, error) {
	blocks := make([]acpsdk.ContentBlock, 0, len(files)+1)
	if text != "" {
		blocks = append(blocks, acpsdk.TextBlock(text))
	}
	for _, file := range files {
		if file.Data != nil {
			if !c.promptCapabilities.EmbeddedContext {
				return nil, fmt.Errorf("ACP agent does not accept embedded attachments")
			}
			uri := (&url.URL{Scheme: "attachment", Path: "/" + file.Name}).String()
			blocks = append(blocks, acpsdk.ResourceBlock(acpsdk.EmbeddedResourceResource{
				BlobResourceContents: &acpsdk.BlobResourceContents{
					Uri: uri, Blob: base64.StdEncoding.EncodeToString(file.Data), MimeType: &file.MIMEType,
				},
			}))
			continue
		}
		// A remote daemon can be running Windows even when the server is not.
		path := file.Path
		if len(path) >= 3 && path[1] == ':' && (path[2] == '\\' || path[2] == '/') {
			path = "/" + strings.ReplaceAll(path, "\\", "/")
		}
		if !strings.HasPrefix(path, "/") {
			return nil, fmt.Errorf("ACP attachment %q needs an absolute path on the execution host", file.Name)
		}
		uri := (&url.URL{Scheme: "file", Path: path}).String()
		block := acpsdk.ResourceLinkBlock(file.Name, uri)
		if file.MIMEType != "" {
			block.ResourceLink.MimeType = &file.MIMEType
		}
		if file.Size > 0 {
			block.ResourceLink.Size = &file.Size
		}
		blocks = append(blocks, block)
	}
	return blocks, nil
}
