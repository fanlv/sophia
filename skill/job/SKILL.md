---
name: sophia-job
description: "仅在请求需要查看或操作 Sophia 中的 Agent 对话任务（Job）时使用。可查询任务列表、状态、队列和对话历史，也可按要求启动任务、追问、等待结果、停止、恢复队列或删除。咨询或修改设置页面等 Sophia 产品功能时，直接处理该功能。"
metadata:
  requires:
    bins: ["sophia-cli"]
  cliHelp: "sophia-cli job --help"
---

# Sophia 对话 Job

用 `sophia-cli job` 操作已连接的 Sophia 后端。连接地址沿用 `SOPHIA_BASE_URL`，登录会话按地址保存。首次使用在终端运行 `sophia-cli auth login --username <用户名>`。命令失败时保留完整错误。

用 `sophia-cli agent list --json` 把 Agent 名称解析成 ID，并查看绑定的执行环境和工作目录。新 Job 使用所选 Agent 的绑定，续聊默认使用最新 Session 的环境和目录。新对话使用用户指定的 AI 提供商和模型，省略时使用 Agent 默认配置。`sophia-cli ai-provider list --json` 可查看后端本机目录，远端可用配置以该环境的 AI 提供商清单为准。操作已有 Job 时按 ID 定位，或通过 Agent 和标题找到用户所指的任务。多个候选会改变操作目标时，先确认目标。

## 发消息和取结果

```sh
sophia-cli job start --agent '<agent-id>' --ai-provider codex --request-id '<uuid>' --text '说明订单导出的实现'
sophia-cli job send '<job-id>' --request-id '<uuid>' --text '把涉及的入口列出来'
sophia-cli job send '<job-id>' --resume-session '<session-id>' --request-id '<uuid>' --text '继续这段对话'
sophia-cli job wait '<job-id>' --message-id '<client-message-id>' --timeout 30m
sophia-cli job history '<job-id>' --session '<session-id>' --limit 80
```

- `start` 会创建 Job 并发出首条消息。普通 Job 的 `send` 默认从会话时间线里最近使用的 Session 继续。用 `--resume-session` 继续指定的交互 Session，并采用该 Session 的提供商、模型、执行环境和目录。`--session` 可为普通回复提供 AI 提供商默认值。
- 给尚无 Session 的 Job 发首条消息时可用 `--ai-provider` 指定提供商。发送多行文本时可把正文传给 stdin 并用 `--text -`。
- 每次新提交用新的请求 ID。同一次提交的结果未知时，用相同参数和 `--request-id` 重试。受理后保留返回的 `jobId` 和 `clientMessageId`。
- 用户要求等回复时，用 `wait` 跟踪该 `clientMessageId`。完成后用回执的 `sessionId` 读取历史，定位对应 ID 的用户消息，再取本轮的助手回复。用 `--before` 传入 `page.beforeCursor` 可继续查较早的消息。`history` 省略 `--session` 时读取时间线中最近使用的对话 Session。图节点历史用 `--session` 指定节点的 Session ID。
- 等待超时后可以沿用相同的 Job ID 和消息 ID 继续等。若给当前正在执行的 Job 发消息，该消息会在当前轮结束后才有机会出队，此时返回排队状态。

## 查找和控制 Job

```sh
sophia-cli job list --agent '<agent-id>' --json
sophia-cli job get '<job-id>'
sophia-cli job stop '<job-id>'
sophia-cli job queue '<job-id>'
sophia-cli job queue continue '<job-id>'
sophia-cli job delete '<job-id>'
```

`stop` 中断当前回复并暂停待发队列。`queue continue` 恢复待发项，重发被中断的那条消息需要新的请求 ID。`delete` 清理 Job 和关联会话，在用户明确要求删除该 Job 时使用。

图工作流编排和启动使用 **sophia-workflow**。定时执行使用 **sophia-schedule**。向人发送 APNs 或微信通知使用 **sophia-notify**。
