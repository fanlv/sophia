# 用户消息与 SSE 推送链路

Web 和 iOS 用 HTTP 创建任务、发送消息和读取历史，用 SSE 接收任务状态和流式结果。AI 提供商可以在本机或
已配对的远端环境运行，共用 Sophia 后端的会话存储和客户端显示契约。

| 内容 | 参考 |
| --- | --- |
| 会话落盘、并发与恢复 | [消息存储](message-storage.md) |
| 历史分页、合并与分享 | [消息拉取](message-pull.md) |
| SSE 缓冲、续传和慢客户端 | [事件流设计](sse-event-buffer-design.md) |
| Graph 节点会话与运行事件 | [Graph 事件流](graph-run-message-storage-and-live-flow.md) |
| 本机及远端 ACP Session | [ACP 执行链路](acp-ai-provider-message-flow.md) |
| 早期事件流演进 | [历史背景](sse-event-buffer-history.md) |

## 消息受理和执行

- `POST /api/v1/job/create` 建立普通任务。发送到 `POST /api/v1/job/:jobId/message`，通过
  `clientMessageId` 关联乐观气泡、后端回执和历史条目。结果未知时可用相同 ID 和相同请求重试。
- `JobMessage` 解析请求和执行目标。普通 Job 忙碌时将消息及目标保存到服务端队列。当前轮成功后按顺序发送下一条。
  当前轮执行失败时，待发消息保留在队列中，用户点击「继续队列」后恢复发送。
  `GET /api/v1/job/:jobId/message/:messageId` 可查询本次提交的回执。
- `jobService.SendMessage` 启动异步轮次。`JobRunner.RunIteration` 按 Session 的环境、工作目录和 AI 提供商版本执行。
  已识别的对话命令可直接返回结果和临时事件。 [路由](../../backend/cmd/web/api.go) · [受理入口](../../backend/cmd/web/handler/job_message.go) · [队列](../../backend/services/job/message_queue.go)

## 状态、历史与实时增量

| 通道 | 内容 |
| --- | --- |
| `GET /api/v1/job/:jobId` | Job 快照和 `lastEventSeq` |
| `GET /api/v1/job/:jobId/messages` | 普通 Job 的分页历史，可跨 Session |
| `GET /api/v1/sessions/:sessionId/messages` | 单个 Session 的历史，Graph 节点对话使用此接口 |
| `GET /api/v1/job/:jobId/events` | 普通 Job 的状态、轮次、用量、对话与队列事件 |
| `GET /api/v1/job/:jobId/graph-run`、`/api/v1/job/:jobId/graph-run/events` | Graph 状态快照与事件流 |

ACP 更新由 `round.Builder` 聚合并转成统一事件。普通任务的 `aiProviderEventHandler` 发布消息、思考、工具和用量，
思考复用文本事件并设置 `external.isThinking`。普通 Job 状态以持久化快照为准，已完成轮次以会话历史为准。
临时事件用于当前连接的准备状态或命令提示，刷新时由快照和历史重建正式内容。
[事件处理器](../../backend/services/job/ai_provider_event_handler.go) · [Job 快照](../../backend/cmd/web/handler/job.go) · [事件发布](../../backend/services/job/executor_pubsub.go)

## SSE 订阅

普通 Job 先读取快照与历史，并从快照返回的事件序号开始订阅。单个 SSE writer 负责发送事件与心跳。
可续传的事件携带递增序号，写出成功后推进读游标。续传点失效时，客户端根据快照和历史重建并重新订阅。

Graph 活跃时页面使用 Graph SSE，运行等待输入或结束时切换到普通 Job SSE。Web 和 iOS 的聊天页合并历史与增量，
保留消息 ID 和已读分页位置。超时或关闭时释放当前流的资源。 [普通 SSE handler](../../backend/cmd/web/handler/job_lifecycle.go) · [Web 对话](../../web/src/hooks/useJobChat.ts) · [iOS 对话](../../ios/Sophia/Features/Chat/ChatViewModel.swift)
