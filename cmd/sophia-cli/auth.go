package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/fanlv/sophia/backend/services/auth"
	"github.com/fanlv/sophia/backend/types/model"
	"github.com/google/uuid"
	"golang.org/x/term"
)

const authUsage = `sophia-cli auth — manage the login session

Usage:
  sophia-cli auth login [--username NAME]
  sophia-cli auth me
  sophia-cli auth logout
  sophia-cli auth recover --username NAME

The recover command runs on the Sophia host and uses its LOCAL_MEMORY directory.
`

func runAuthGroup(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, authUsage)
		return errUsage
	}
	switch args[0] {
	case "login":
		return cmdAuthLogin(args[1:])
	case "me":
		return cmdAuthMe(args[1:])
	case "logout":
		return cmdAuthLogout(args[1:])
	case "recover":
		return cmdAuthRecover(args[1:])
	case "-h", "--help", "help":
		fmt.Print(authUsage)
		return nil
	default:
		fmt.Fprintf(os.Stderr, "unknown auth command %q\n\n%s", args[0], authUsage)
		return errUsage
	}
}

func cmdAuthLogin(args []string) error {
	fs := flag.NewFlagSet("auth login", flag.ContinueOnError)
	username := fs.String("username", "", "login username")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("auth login takes no positional arguments")
	}
	client := newAnonymousClient()
	if client.initErr != nil {
		return client.initErr
	}
	if strings.TrimSpace(*username) == "" {
		fmt.Fprint(os.Stderr, "Username: ")
		if _, err := fmt.Fscanln(os.Stdin, username); err != nil {
			return err
		}
	}
	password, err := readAuthSecret("Password")
	if err != nil {
		return fmt.Errorf("read password: %w", err)
	}
	nonce, err := uuid.NewRandom()
	if err != nil {
		return err
	}
	loginNonce := nonce.String()
	resp, body, err := submitAuthRequest(client, "/api/v1/auth/login", model.LoginRequest{
		Username: *username, Password: password, LoginNonce: loginNonce,
	})
	password = ""
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusPreconditionRequired {
		var challenge model.TOTPChallenge
		if err := json.Unmarshal(body, &challenge); err == nil && challenge.Challenge != "" {
			for {
				code, err := readAuthSecret("Six-digit authenticator code")
				if err != nil {
					return fmt.Errorf("read verification code: %w", err)
				}
				resp, body, err = submitAuthRequest(client, "/api/v1/auth/login/totp", model.TOTPVerification{
					Challenge: challenge.Challenge, LoginNonce: loginNonce, Code: code,
				})
				if err != nil {
					return err
				}
				if resp.StatusCode != http.StatusBadRequest {
					break
				}
				fmt.Fprintln(os.Stderr, strings.TrimSpace(string(body)))
			}
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("backend returned %s: %s", resp.Status, strings.TrimSpace(string(body)))
	}
	var principal model.AuthPrincipal
	if err := json.Unmarshal(body, &principal); err != nil {
		return err
	}
	var cookie string
	for _, item := range resp.Cookies() {
		if item.Name == auth.CookieName {
			cookie = item.Value
			break
		}
	}
	if cookie == "" {
		return errors.New("login response did not include quartet_session cookie")
	}
	if err := saveStoredSession(client.baseURL, storedSession{Cookie: cookie, CSRFToken: principal.CSRFToken}); err != nil {
		return err
	}
	fmt.Printf("logged in as %s (%s)\n", principal.User.DisplayName, principal.User.Username)
	return nil
}

func readAuthSecret(label string) (string, error) {
	fmt.Fprintf(os.Stderr, "%s: ", label)
	raw, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	defer clear(raw)
	return string(raw), err
}

func submitAuthRequest(client *client, path string, body any) (*http.Response, []byte, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, nil, err
	}
	defer clear(raw)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, client.endpoint(path), bytes.NewReader(raw))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	httpClient := *client.http
	httpClient.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		origin := via[0].URL
		if next.URL.Scheme != origin.Scheme || next.URL.Host != origin.Host || len(via) >= 10 {
			return http.ErrUseLastResponse
		}
		if client.http.CheckRedirect != nil {
			return client.http.CheckRedirect(next, via)
		}
		return nil
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(resp.Body)
	return resp, payload, err
}

func cmdAuthRecover(args []string) error {
	fs := flag.NewFlagSet("auth recover", flag.ContinueOnError)
	username := fs.String("username", "", "login username")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 || strings.TrimSpace(*username) == "" {
		return errors.New("auth recover requires --username NAME")
	}
	service, err := auth.NewService()
	if err != nil {
		return err
	}
	code, err := service.IssueLocalTOTPRecovery(*username)
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "Use this one-time recovery code within 10 minutes to bind a new authenticator.")
	fmt.Println(code)
	return nil
}

func cmdAuthMe(args []string) error {
	if len(args) != 0 {
		return fmt.Errorf("auth me takes no arguments")
	}
	raw, err := newClient().do(context.Background(), http.MethodGet, "/api/v1/auth/me", nil)
	if err != nil {
		return err
	}
	fmt.Println(string(raw))
	return nil
}
func cmdAuthLogout(args []string) error {
	if len(args) != 0 {
		return fmt.Errorf("auth logout takes no arguments")
	}
	client := newClient()
	_, requestErr := client.do(context.Background(), http.MethodPost, "/api/v1/auth/logout", nil)
	baseURLs := []string{client.baseURL}
	if client.baseURL == "" {
		baseURLs = localBackendURLs
	}
	if err := clearStoredSessions(baseURLs); err != nil {
		return err
	}
	if requestErr != nil {
		return fmt.Errorf("local session cleared; backend logout failed: %w", requestErr)
	}
	fmt.Println("logged out")
	return nil
}
