package main

import (
	"context"
	"errors"
	"os"
	"os/user"
	"path/filepath"

	"github.com/fanlv/sophia/backend/pkg/executil"
)

const serviceName = "sophia-daemon"

type serviceConfig struct {
	user       string
	home       string
	binary     string
	state      string
	searchPath string
}

func service(ctx context.Context, action, state string) error {
	current, err := user.Current()
	if err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return err
	}
	cfg := serviceConfig{user: current.Username, home: current.HomeDir, binary: executable,
		state: state, searchPath: os.Getenv("PATH")}
	return platformService(ctx, action, cfg)
}

func command(ctx context.Context, name string, args ...string) error {
	cmd := executil.CommandContext(ctx, name, args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd.Run()
}

func installServiceFile(ctx context.Context, destination, contents string) error {
	file, err := os.CreateTemp("", "sophia-daemon-service-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(contents)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return err
	}
	return command(ctx, "sudo", "install", "-o", "root", "-m", "0644", file.Name(), destination)
}
