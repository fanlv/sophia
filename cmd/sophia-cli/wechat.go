package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/fanlv/sophia/backend/types/model"
)

const wechatUsage = `sophia-cli wechat — WeChat (iLink) helpers

Usage:
  sophia-cli wechat <command> [flags]

Commands:
  send       Push a text message to WeChat user(s) through the backend
  status     Show the current delivery status of an outbox task
  accounts   List the logged-in iLink account(s) (IDs for send --user)

Run "sophia-cli wechat <command> -h" for command-specific flags.
`

// runWeChatGroup dispatches the `wechat` group's subcommands.
func runWeChatGroup(args []string) error {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, wechatUsage)
		return errUsage
	}
	cmd := args[0]
	rest := args[1:]
	switch cmd {
	case "send":
		return cmdWeChatSend(rest)
	case "status":
		return cmdWeChatStatus(rest)
	case "accounts":
		return cmdWeChatAccounts(rest)
	case "-h", "--help", "help":
		fmt.Print(wechatUsage)
		return nil
	default:
		fmt.Fprintf(os.Stderr, "unknown wechat command %q\n\n%s", cmd, wechatUsage)
		return errUsage
	}
}

func cmdWeChatStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	fs.Usage = usageFor("wechat", fs, "status <taskId>", "Show one outbox task's delivery status as JSON.")
	id, err := parseIDAndFlags(fs, args, "taskId")
	if err != nil {
		return err
	}
	if id == "." || id == ".." || strings.ContainsAny(id, "/\\") {
		return fmt.Errorf("invalid WeChat outbox task ID %q", id)
	}
	result, err := getWeChatDelivery(context.Background(), newClient(), id)
	if err != nil {
		return err
	}
	return printJSON(result)
}

// wechatAccount is one row of GET /api/v1/wechat/accounts.
type wechatAccount struct {
	ILinkBotID  string `json:"ilink_bot_id"`
	ILinkUserID string `json:"ilink_user_id"`
	Status      string `json:"status"`
}

// wechatAccountsResponse mirrors the backend's {accounts: [...]} reply.
type wechatAccountsResponse struct {
	Accounts []wechatAccount `json:"accounts"`
}

// cmdWeChatAccounts lists the logged-in iLink account(s). The ilink_user_id
// values are what `wechat send --user` takes; without this command there is no
// way to discover them from the CLI.
func cmdWeChatAccounts(args []string) error {
	fs := flag.NewFlagSet("accounts", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "print the raw list as JSON")
	fs.Usage = usageFor("wechat", fs, "accounts [--json]",
		"List the logged-in iLink account(s). The ilink_user_id column feeds wechat send --user.")
	if err := parseFlagsNoArgs(fs, args); err != nil {
		return err
	}

	resp, err := newClient().wechatAccounts(context.Background())
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(resp.Accounts)
	}
	if len(resp.Accounts) == 0 {
		fmt.Fprintln(os.Stderr, "no WeChat accounts logged in")
		return nil
	}
	for _, a := range resp.Accounts {
		fmt.Printf("%s\t%s\t%s\n", a.ILinkUserID, a.ILinkBotID, a.Status)
	}
	return nil
}

// stringList collects a repeated flag value (e.g. --user a --user b).
type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }

func (s *stringList) Set(v string) error {
	*s = append(*s, v)
	return nil
}

// cmdWeChatSend pushes a text message via POST /api/v1/wechat/send. Content
// comes from --file or stdin; recipients default to the backend's WeChat
// admin whitelist when no --user is given, which is what scheduled-job
// prompts want ("notify the operator").
func cmdWeChatSend(args []string) error {
	fs := flag.NewFlagSet("send", flag.ContinueOnError)
	var users stringList
	fs.Var(&users, "user", "iLink user ID to send to; repeatable. Default: the backend's WeChat admin whitelist")
	file := fs.String("file", "-", `read message content from this file ("-" or empty means stdin)`)
	idempotencyKey := fs.String("idempotency-key", "", "stable key used to reuse an existing durable outbox task")
	wait := fs.Bool("wait", true, "wait for the durable outbox tasks to reach sent")
	timeout := fs.Duration("timeout", 5*time.Minute, "maximum delivery wait after enqueueing")
	fs.Usage = func() {
		fmt.Fprintf(os.Stderr, "Usage: sophia-cli wechat send [--user <id>]... [--file <path>]\n\nPush a WeChat message through the backend. Content is read from --file, or stdin when --file is omitted or '-'.\n\nFlags:\n")
		fs.PrintDefaults()
	}
	if err := parseFlagsNoArgs(fs, args); err != nil {
		return err
	}
	if *wait && *timeout <= 0 {
		return fmt.Errorf("--timeout must be positive when waiting for delivery")
	}

	var content []byte
	var err error
	if *file == "" || *file == "-" {
		content, err = io.ReadAll(os.Stdin)
	} else {
		content, err = os.ReadFile(*file)
	}
	if err != nil {
		return fmt.Errorf("read message content: %w", err)
	}
	if strings.TrimSpace(string(content)) == "" {
		return fmt.Errorf("message content is empty")
	}

	client := newClient()
	if err := client.verifyWeChatOutbox(context.Background()); err != nil {
		return err
	}
	resp, err := client.sendWeChat(context.Background(), &model.WeChatSendMessageRequest{
		Content:        string(content),
		ToUserIDs:      users,
		IdempotencyKey: strings.TrimSpace(*idempotencyKey),
	})
	if err != nil {
		return err
	}

	if len(resp.Results) == 0 {
		return fmt.Errorf("backend returned no WeChat outbox tasks")
	}
	pending := make(map[string]model.WeChatSendResult, len(resp.Results))
	for _, result := range resp.Results {
		if result.TaskID == "" {
			return fmt.Errorf("backend returned empty outbox task id for %s", result.ToUserID)
		}
		printWeChatDelivery(result)
		if result.Status != model.WeChatOutboxStatusSent {
			pending[result.TaskID] = result
		}
	}
	if !*wait || len(pending) == 0 {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()
	return waitForWeChatDelivery(ctx, client, pending)
}

func waitForWeChatDelivery(ctx context.Context, client *client, pending map[string]model.WeChatSendResult) error {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for len(pending) > 0 {
		for taskID, previous := range pending {
			current, err := getWeChatDelivery(ctx, client, taskID)
			if err != nil {
				return wechatDeliveryWaitError(pending, err)
			}
			if current != previous {
				printWeChatDelivery(current)
			}
			if current.Status == model.WeChatOutboxStatusSent {
				delete(pending, taskID)
			} else {
				pending[taskID] = current
			}
		}
		if len(pending) > 0 {
			select {
			case <-ticker.C:
			case <-ctx.Done():
				return wechatDeliveryWaitError(pending, ctx.Err())
			}
		}
	}
	return nil
}

func getWeChatDelivery(ctx context.Context, client *client, taskID string) (model.WeChatSendResult, error) {
	response, err := client.getWeChatOutbox(ctx, taskID)
	if err != nil {
		return model.WeChatSendResult{}, err
	}
	if response.Result == nil || response.Result.TaskID != taskID {
		return model.WeChatSendResult{}, fmt.Errorf("backend did not return a delivery result for outbox task %s", taskID)
	}
	return *response.Result, nil
}

func printWeChatDelivery(result model.WeChatSendResult) {
	fmt.Printf("%s\t%s\ttask=%s (%d/%d chunk(s))",
		result.ToUserID, result.Status, result.TaskID, result.Chunks, result.TotalChunks)
	if result.Error != "" {
		fmt.Printf("\t%s", result.Error)
	}
	fmt.Println()
}

func wechatDeliveryWaitError(pending map[string]model.WeChatSendResult, err error) error {
	tasks := make([]string, 0, len(pending))
	for id := range pending {
		tasks = append(tasks, id)
	}
	slices.Sort(tasks)
	return fmt.Errorf("WeChat delivery wait ended with pending outbox tasks %s: %w", strings.Join(tasks, ", "), err)
}
