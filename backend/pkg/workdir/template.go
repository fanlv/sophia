package workdir

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var variable = regexp.MustCompile(`\$\$|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*`)

func IsTemplate(input string) bool {
	return variable.MatchString(input)
}

// Expand resolves environment references in a directory on the machine that
// will use it. A doubled dollar sign stands for a literal dollar sign.
func Expand(input string) (string, error) {
	var missing string
	dir := variable.ReplaceAllStringFunc(input, func(ref string) string {
		if ref == "$$" {
			return "$"
		}
		key := strings.Trim(ref[1:], "{}")
		value := os.Getenv(key)
		if key == "HOME" && value == "" {
			value, _ = os.UserHomeDir()
		}
		if value == "" && missing == "" {
			missing = key
		}
		return value
	})
	if missing != "" {
		return "", fmt.Errorf("working directory %q: environment variable %s is unset or empty", input, missing)
	}
	if !filepath.IsAbs(dir) {
		return "", fmt.Errorf("working directory %q must resolve to an absolute path", input)
	}
	return dir, nil
}

// ValidationError identifies the configured directory without returning
// environment variable values from a failed filesystem lookup.
func ValidationError(template string, err error) error {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return &fs.PathError{Op: pathErr.Op, Path: template, Err: pathErr.Err}
	}
	return fmt.Errorf("working directory %q: %w", template, err)
}
