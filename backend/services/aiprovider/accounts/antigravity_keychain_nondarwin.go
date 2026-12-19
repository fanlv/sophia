//go:build !darwin

package accounts

import "context"

func nativeAgyKeychain() *agyKeychain { return nil }

func removeClaudeProfileKeychain(context.Context, string) error { return nil }
