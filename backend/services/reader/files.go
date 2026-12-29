package reader

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/collate"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/language"
)

const (
	// MaxDocumentSize is the maximum size of a document opened for reading.
	MaxDocumentSize = 8 << 20
	maxImageSize    = 32 << 20
	maxDirectories  = 30_000
	maxFiles        = 50_000
)

var (
	ErrInvalid     = errors.New("Reader 参数无效")
	ErrConflict    = errors.New("Reader 数据冲突")
	ErrUnsupported = errors.New("Reader 不支持该格式")
	ErrTooLarge    = errors.New("Reader 内容过大")
	shellEscape    = regexp.MustCompile(`\\(.)`)
)

var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".svg": "image/svg+xml",
}

type Entry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Dir  bool   `json:"-"`
}

type Directory struct {
	Path      string  `json:"dir"`
	Name      string  `json:"name"`
	Parent    string  `json:"parent"`
	Dirs      []Entry `json:"dirs"`
	Files     []Entry `json:"files"`
	Truncated bool    `json:"truncated"`
}

type OpenedFile struct {
	io.ReadCloser
	Size     int64
	Modified time.Time
}

type Filesystem interface {
	Stat(ctx context.Context, path string) (Entry, error)
	List(ctx context.Context, path, scope string) (Directory, error)
	Open(ctx context.Context, path, scope string, limit int64) (OpenedFile, error)
}

type Browser struct {
	FS   Filesystem
	Home string
	Base string
}

type Document struct {
	Text     string `json:"text"`
	Modified int64  `json:"modified"`
	Size     int    `json:"size"`
	Plain    bool   `json:"plain"`
}

type OpenResult struct {
	Kind       string    `json:"kind"`
	Path       string    `json:"path"`
	Name       string    `json:"name"`
	Dir        string    `json:"dir"`
	ShowHidden bool      `json:"showHidden"`
	File       *Document `json:"file,omitempty"`
	Listing    Directory `json:"listing"`
}

type Index struct {
	Files     []string `json:"files"`
	Skipped   int      `json:"skipped"`
	Truncated bool     `json:"truncated"`
}

func TextFormat(name string) (supported, plain bool) {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".mdx":
		return true, false
	case ".txt", ".text", ".log":
		return true, true
	default:
		return false, false
	}
}

func excluded(name string) bool {
	return strings.HasPrefix(name, ".") || name == "node_modules" || name == "__pycache__"
}

func AbsolutePath(name string) (string, error) {
	if !filepath.IsAbs(name) || strings.ContainsRune(name, 0) {
		return "", fmt.Errorf("%w：请填写绝对路径。", ErrInvalid)
	}
	return filepath.Clean(name), nil
}

func (b Browser) Resolve(ctx context.Context, input string) (Entry, error) {
	raw := strings.TrimSpace(input)
	if len(raw) >= 2 && (raw[0] == '"' || raw[0] == '\'') && raw[len(raw)-1] == raw[0] {
		raw = raw[1 : len(raw)-1]
	}
	switch {
	case raw == "" || strings.ContainsRune(raw, 0):
		return Entry{}, fmt.Errorf("%w：请输入文件或目录路径。", ErrInvalid)
	case strings.HasPrefix(strings.ToLower(raw), "file://"):
		address, err := url.Parse(raw)
		if err != nil || address.User != nil || (address.Host != "" && !strings.EqualFold(address.Host, "localhost")) || !filepath.IsAbs(address.Path) {
			return Entry{}, fmt.Errorf("%w：文件地址格式不正确。", ErrInvalid)
		}
		raw = address.Path
	case raw == "~" || strings.HasPrefix(raw, "~/"):
		if b.Home == "" {
			return Entry{}, fmt.Errorf("%w：此环境未提供主目录，请填写绝对路径。", ErrInvalid)
		}
		raw = filepath.Join(b.Home, strings.TrimPrefix(raw, "~"))
	case !filepath.IsAbs(raw) && b.Base != "":
		raw = filepath.Join(b.Base, raw)
	}
	name, err := AbsolutePath(raw)
	if err != nil {
		return Entry{}, err
	}
	entry, err := b.FS.Stat(ctx, name)
	if errors.Is(err, os.ErrNotExist) && strings.Contains(name, `\`) {
		if unescaped, attempt := b.FS.Stat(ctx, shellEscape.ReplaceAllString(name, "$1")); attempt == nil {
			return unescaped, nil
		}
	}
	return entry, err
}

func (b Browser) OpenPath(ctx context.Context, input string, hidden bool) (OpenResult, error) {
	entry, err := b.Resolve(ctx, input)
	if err != nil {
		return OpenResult{}, err
	}
	result := OpenResult{Kind: "dir", Path: entry.Path, Dir: entry.Path, Name: entry.Name, ShowHidden: hidden}
	if !entry.Dir {
		file, err := b.Read(ctx, entry.Path, "")
		if err != nil {
			return OpenResult{}, err
		}
		result.Kind, result.Dir, result.File = "file", filepath.Dir(entry.Path), &file
		result.ShowHidden = hidden || excluded(entry.Name)
	}
	result.Listing, err = b.Directory(ctx, result.Dir, result.ShowHidden)
	return result, err
}

func (b Browser) Directory(ctx context.Context, name string, hidden bool) (Directory, error) {
	if strings.TrimSpace(name) == "" {
		name = b.Base
	} else if !filepath.IsAbs(name) {
		entry, err := b.Resolve(ctx, name)
		if err != nil {
			return Directory{}, err
		}
		name = entry.Path
	}
	name, err := AbsolutePath(name)
	if err != nil {
		return Directory{}, err
	}
	dir, err := b.list(ctx, name, "", hidden)
	if err != nil {
		return Directory{}, err
	}
	order := collate.New(language.SimplifiedChinese, collate.Numeric, collate.IgnoreCase)
	sort.SliceStable(dir.Dirs, func(i, j int) bool { return order.CompareString(dir.Dirs[i].Name, dir.Dirs[j].Name) < 0 })
	sort.SliceStable(dir.Files, func(i, j int) bool { return order.CompareString(dir.Files[i].Name, dir.Files[j].Name) < 0 })
	return dir, nil
}

func (b Browser) list(ctx context.Context, name, scope string, hidden bool) (Directory, error) {
	listing, err := b.FS.List(ctx, name, scope)
	if err != nil {
		return Directory{}, err
	}
	dirs := make([]Entry, 0, len(listing.Dirs))
	files := make([]Entry, 0, len(listing.Files))
	for _, entry := range listing.Dirs {
		if hidden || !excluded(entry.Name) {
			dirs = append(dirs, entry)
		}
	}
	for _, entry := range listing.Files {
		if readable, _ := TextFormat(entry.Name); readable && (hidden || !excluded(entry.Name)) {
			files = append(files, entry)
		}
	}
	listing.Dirs = dirs[:min(maxDirectories, len(dirs))]
	listing.Files = files[:min(maxFiles, len(files))]
	listing.Truncated = listing.Truncated || len(dirs) > maxDirectories || len(files) > maxFiles
	return listing, nil
}

func (b Browser) Scan(ctx context.Context, root string) (Index, error) {
	result := Index{Files: []string{}}
	dirs := []string{root}
	for i := 0; i < len(dirs); i++ {
		if err := ctx.Err(); err != nil {
			result.Truncated = true
			break
		}
		listing, err := b.list(ctx, dirs[i], root, false)
		if err != nil {
			if i == 0 {
				return result, err
			}
			result.Skipped++
			continue
		}
		result.Truncated = result.Truncated || listing.Truncated
		for _, dir := range listing.Dirs {
			if len(dirs) == maxDirectories {
				result.Truncated = true
				break
			}
			dirs = append(dirs, dir.Path)
		}
		for _, file := range listing.Files {
			if len(result.Files) == maxFiles {
				result.Truncated = true
				return result, nil
			}
			if rel, err := filepath.Rel(root, file.Path); err == nil && filepath.IsLocal(rel) {
				result.Files = append(result.Files, filepath.ToSlash(rel))
			}
		}
	}
	return result, nil
}

func LibraryPath(root, relative string) (string, error) {
	for _, part := range strings.Split(relative, "/") {
		if part == "" || excluded(part) || strings.ContainsAny(part, "\\\x00") {
			return "", fmt.Errorf("%w：文件路径无效。", os.ErrPermission)
		}
	}
	return filepath.Join(root, filepath.FromSlash(relative)), nil
}

func openFile(ctx context.Context, fs Filesystem, name, scope string, limit int64) (OpenedFile, error) {
	file, err := fs.Open(ctx, name, scope, limit)
	if err != nil {
		return OpenedFile{}, err
	}
	if file.Size > limit {
		file.Close()
		return OpenedFile{}, fmt.Errorf("%w：文件超过 %d MB，无法预览。", ErrTooLarge, limit>>20)
	}
	return file, nil
}

func (b Browser) Read(ctx context.Context, name, scope string) (Document, error) {
	readable, plain := TextFormat(name)
	if !readable {
		return Document{}, fmt.Errorf("%w：仅支持 Markdown 和文本文件。", ErrUnsupported)
	}
	file, err := openFile(ctx, b.FS, name, scope, MaxDocumentSize)
	if err != nil {
		return Document{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, file.Size))
	if err != nil {
		return Document{}, err
	}
	if int64(len(data)) != file.Size {
		return Document{}, fmt.Errorf("文档读取不完整：%w", io.ErrUnexpectedEOF)
	}
	text, err := decode(data)
	return Document{Text: text, Modified: file.Modified.UnixMilli(), Size: len(data), Plain: plain}, err
}

func (b Browser) Image(ctx context.Context, name, scope string) (OpenedFile, string, error) {
	typ, ok := imageTypes[strings.ToLower(filepath.Ext(name))]
	if !ok {
		return OpenedFile{}, "", fmt.Errorf("%w：不支持这种图片格式。", ErrUnsupported)
	}
	file, err := openFile(ctx, b.FS, name, scope, maxImageSize)
	return file, typ, err
}

func decode(data []byte) (string, error) {
	switch {
	case bytes.HasPrefix(data, []byte{0xff, 0xfe}), bytes.HasPrefix(data, []byte{0xfe, 0xff}):
		decoded, err := unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder().Bytes(data)
		return string(decoded), err
	case bytes.ContainsRune(data, 0):
		return "", fmt.Errorf("%w：该文件似乎不是纯文本。", ErrUnsupported)
	case utf8.Valid(data):
		return string(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})), nil
	default:
		decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(data)
		return string(decoded), err
	}
}
