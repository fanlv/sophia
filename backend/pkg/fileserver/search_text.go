package fileserver

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
)

var errSearchUTF8 = errors.New("invalid UTF-8")

func searchFileContents(ctx context.Context, path string, terms []string, open func(context.Context, string) (io.ReadCloser, error)) (string, int, error) {
	snippet, line, err := readSearchFile(ctx, path, terms, open, false)
	if errors.Is(err, errSearchUTF8) {
		return readSearchFile(ctx, path, terms, open, true)
	}
	return snippet, line, err
}

func readSearchFile(ctx context.Context, path string, terms []string, open func(context.Context, string) (io.ReadCloser, error), gb18030 bool) (string, int, error) {
	file, err := open(ctx, path)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	stop := context.AfterFunc(ctx, func() { _ = file.Close() })
	defer stop()

	text, checkUTF8, err := searchTextReader(file, gb18030)
	if err != nil {
		return "", 0, fmt.Errorf("read %q: %w", path, err)
	}
	if text == nil {
		return "", 0, nil
	}
	snippet, line, err := matchSearchText(ctx, text, terms, checkUTF8)
	if err != nil {
		return "", 0, fmt.Errorf("read %q: %w", path, err)
	}
	return snippet, line, nil
}

func searchTextReader(file io.Reader, gb18030 bool) (*bufio.Reader, bool, error) {
	reader := bufio.NewReaderSize(file, 32<<10)
	sample, err := reader.Peek(512)
	if err != nil && err != io.EOF {
		return nil, false, err
	}
	if len(sample) >= 2 && (sample[0] == 0xff && sample[1] == 0xfe || sample[0] == 0xfe && sample[1] == 0xff) {
		decoded := unicode.UTF16(unicode.LittleEndian, unicode.UseBOM).NewDecoder().Reader(reader)
		return bufio.NewReaderSize(decoded, reader.Size()), false, nil
	}
	for _, value := range sample {
		if value < 0x20 && (value < '\t' || value > '\r') && value != 0x1b {
			return nil, false, nil
		}
	}
	if gb18030 {
		return bufio.NewReaderSize(simplifiedchinese.GB18030.NewDecoder().Reader(reader), reader.Size()), false, nil
	}
	return reader, true, nil
}

func matchSearchText(ctx context.Context, text *bufio.Reader, terms []string, checkUTF8 bool) (string, int, error) {
	const snippetLength = 160
	overlap := 0
	for _, term := range terms {
		overlap = max(overlap, utf8.UTFMax*utf8.RuneCountInString(term))
	}
	pending := slices.Clone(terms)
	var tail []byte
	snippet, firstLine := "", 0
	line := 1
	for ctx.Err() == nil {
		chunk, err := text.ReadSlice('\n')
		if err != nil && !errors.Is(err, bufio.ErrBufferFull) && err != io.EOF {
			return "", 0, err
		}
		if len(tail) > 0 {
			chunk = append(tail, chunk...)
		}
		end := len(chunk)
		continued := errors.Is(err, bufio.ErrBufferFull)
		if continued {
			last := end - 1
			for last > 0 && !utf8.RuneStart(chunk[last]) {
				last--
			}
			if !utf8.FullRune(chunk[last:]) {
				end = last
			}
		}
		if checkUTF8 && !utf8.Valid(chunk[:end]) {
			return "", 0, errSearchUTF8
		}
		original := string(chunk[:end])
		if strings.ContainsRune(original, 0) {
			return "", 0, nil
		}
		folded := strings.ToLower(original)
		pending = slices.DeleteFunc(pending, func(term string) bool {
			at := strings.Index(folded, term)
			if at < 0 {
				return false
			}
			if firstLine == 0 {
				firstLine = line
				runes := []rune(strings.TrimRight(original, "\r\n"))
				start := max(0, utf8.RuneCountInString(folded[:at])-40)
				end := min(len(runes), start+snippetLength)
				snippet = strings.TrimSpace(string(runes[start:end]))
				if start > 0 {
					snippet = "…" + snippet
				}
				if end < len(runes) {
					snippet += "…"
				}
			}
			return true
		})
		if len(pending) == 0 {
			return snippet, firstLine, nil
		}
		if err == io.EOF {
			break
		}
		if continued {
			// Keep enough of a long line to match a word across reads.
			start := max(0, len(chunk)-overlap)
			for start > 0 && !utf8.RuneStart(chunk[start]) {
				start--
			}
			tail = append(tail[:0], chunk[start:]...)
		} else {
			tail = tail[:0]
			line++
		}
	}
	return "", 0, ctx.Err()
}
