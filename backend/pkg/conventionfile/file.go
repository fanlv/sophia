package conventionfile

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/fanlv/sophia/backend/pkg/executil"
	"github.com/google/uuid"
)

const (
	Name      = "AGENTS.md"
	opening   = "<!-- sophia:project-convention "
	closing   = "<!-- /sophia:project-convention -->"
	fileLimit = 160 << 10
)

var ErrConflict = errors.New("project convention file conflict")

type Change struct {
	ID        string `json:"id"`
	Version   uint64 `json:"version"`
	Body      string `json:"body,omitempty"`
	Directory string `json:"directory"`
	Remove    bool   `json:"remove,omitempty"`
	Inspect   bool   `json:"inspect,omitempty"`
	Preview   string `json:"preview,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Block     string `json:"block,omitempty"`
	Apply     bool   `json:"apply,omitempty"`
}

type Preview struct {
	Directory    string `json:"directory"`
	Branch       string `json:"branch"`
	Block        string `json:"block"`
	DesiredBlock string `json:"desiredBlock"`
	Token        string `json:"token,omitempty"`
	Before       string `json:"before,omitempty"`
	After        string `json:"after,omitempty"`
}

type fileState struct {
	text   string
	exists bool
	mode   fs.FileMode
}

var writeMu sync.Mutex

func CheckBody(body string) bool {
	return utf8.ValidString(body) && !strings.Contains(body, opening) && !strings.Contains(body, closing)
}

func checksum(data string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(data)))
}

// Process reads one project file and edits only the convention's marked block.
func Process(ctx context.Context, path string, req Change) (Preview, error) {
	if _, err := uuid.Parse(req.ID); err != nil || !CheckBody(req.Body) {
		return Preview{}, fmt.Errorf("invalid project convention block")
	}
	dir, err := filepath.EvalSymlinks(path)
	if err != nil {
		return Preview{}, err
	}
	if req.Directory != dir {
		return Preview{}, fmt.Errorf("%w: project path %q now points to %q", ErrConflict, path, dir)
	}
	if req.Apply {
		writeMu.Lock()
		defer writeMu.Unlock()
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Preview{}, err
	}
	defer root.Close()
	file, err := readFile(root)
	if err != nil {
		return Preview{}, err
	}
	branch, err := gitBranch(ctx, dir)
	if err != nil {
		return Preview{}, err
	}
	before, block, after, err := splitBlock(file.text, req.ID)
	if err != nil {
		return Preview{}, err
	}
	desired := ""
	if !req.Remove {
		desired = fmt.Sprintf("%sid=%s version=%d -->\n%s\n%s\n", opening, req.ID, req.Version, strings.TrimRight(req.Body, "\n"), closing)
	}
	result := Preview{Directory: dir, Branch: branch, Block: checksum(block), DesiredBlock: checksum(desired)}
	switch {
	case req.Inspect:
		return result, nil
	case !req.Apply:
		result.Token = checksum(fmt.Sprintf("%q\n%q\n%q\n%q", dir, branch, file.text, desired))
		result.Before = file.text
		result.After = before + desired + after
		return result, nil
	case req.Preview != "":
		if actual := checksum(fmt.Sprintf("%q\n%q\n%q\n%q", dir, branch, file.text, desired)); req.Preview != actual {
			return Preview{}, fmt.Errorf("%w: the branch, file or published version changed since the preview", ErrConflict)
		}
	case branch != req.Branch:
		return Preview{}, fmt.Errorf("%w: branch changed from %q to %q", ErrConflict, req.Branch, branch)
	case result.Block != req.Block && result.Block != result.DesiredBlock:
		return Preview{}, fmt.Errorf("%w: the managed block was edited or removed", ErrConflict)
	}
	if block == desired {
		return result, nil
	}
	next := before + desired + after
	if len(next) > fileLimit {
		return Preview{}, fmt.Errorf("%s would exceed %d bytes", Name, fileLimit)
	}
	if err := writeFile(ctx, root, branch, file, next); err != nil {
		return Preview{}, err
	}
	result.Block = result.DesiredBlock
	return result, nil
}

func splitBlock(content, id string) (string, string, string, error) {
	start := strings.Index(content, opening)
	end := strings.Index(content, closing)
	if start < 0 && end < 0 {
		before := content
		if content != "" && !strings.HasSuffix(content, "\n") {
			before += "\n"
		}
		return before, "", "", nil
	}
	if start < 0 || end <= start || (start != 0 && content[start-1] != '\n') ||
		!strings.HasPrefix(content[start:], opening+"id="+id+" ") ||
		strings.Contains(content[start+len(opening):], opening) ||
		strings.Contains(content[end+len(closing):], closing) {
		return "", "", "", fmt.Errorf("%w: %s has invalid markers or a block owned by another convention", ErrConflict, Name)
	}
	finish := end + len(closing)
	if finish < len(content) && content[finish] != '\n' {
		return "", "", "", fmt.Errorf("%w: %s has an invalid closing marker", ErrConflict, Name)
	}
	if finish < len(content) {
		finish++
	}
	return content[:start], content[start:finish], content[finish:], nil
}

func readFile(root *os.Root) (fileState, error) {
	stat, err := root.Lstat(Name)
	if errors.Is(err, os.ErrNotExist) {
		return fileState{mode: 0644}, nil
	}
	if err != nil {
		return fileState{}, err
	}
	if !stat.Mode().IsRegular() {
		return fileState{}, fmt.Errorf("%w: %s must be a regular file", ErrConflict, Name)
	}
	f, err := root.Open(Name)
	if err != nil {
		return fileState{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, fileLimit+1))
	if err != nil {
		return fileState{}, err
	}
	if len(data) > fileLimit || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return fileState{}, fmt.Errorf("%w: %s must be UTF-8 text of at most %d bytes", ErrConflict, Name, fileLimit)
	}
	return fileState{text: string(data), exists: true, mode: stat.Mode().Perm()}, nil
}

func writeFile(ctx context.Context, root *os.Root, branch string, previous fileState, content string) error {
	temp := ".sophia-convention-" + uuid.NewString()
	out, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, previous.mode)
	if err != nil {
		return err
	}
	defer root.Remove(temp)
	_, writeErr := out.WriteString(content)
	if err := errors.Join(writeErr, out.Close()); err != nil {
		return err
	}
	currentBranch, err := gitBranch(ctx, root.Name())
	if err != nil {
		return err
	}
	current, err := readFile(root)
	if err != nil {
		return err
	}
	if current != previous || currentBranch != branch {
		return fmt.Errorf("%w: %s or branch changed during write", ErrConflict, Name)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return root.Rename(temp, Name)
}

func gitBranch(ctx context.Context, dir string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	find := func(args ...string) (string, error) {
		cmd := executil.CommandContext(ctx, "git", args...)
		cmd.Dir = dir
		out, err := cmd.Output()
		return strings.TrimSpace(string(out)), err
	}
	for candidate := dir; ; candidate = filepath.Dir(candidate) {
		if _, err := os.Stat(filepath.Join(candidate, ".git")); err == nil {
			if branch, err := find("symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
				return branch, nil
			}
			head, err := find("rev-parse", "--verify", "HEAD")
			if err != nil {
				return "", fmt.Errorf("read Git branch for %q: %w", dir, err)
			}
			return "detached/" + head, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		if filepath.Dir(candidate) == candidate {
			return "(no repository)", nil
		}
	}
}
