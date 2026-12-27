# Graph 工作流的消息、事件与重连

Graph 运行固定使用绑定的执行环境。即使 ACP 或 Shell 在远端 daemon 上运行，图状态和会话历史也由 Sophia 后端保存。

## 保存内容

| 数据 | 位置与用途 |
| --- | --- |
| 节点的会话历史 | 节点 Session 的 `.meta/messages.jsonl`。保存用户消息、助手回答、思考和工具结果。页面读取历史时用稳定的消息 ID 合并实时气泡。 |
| 运行快照 | Job 下的 `graph_run/`。保存进度、节点实例、变量、会话关系和恢复状态。 |
| 运行事件日志 | `graph_run/events.jsonl`。保存结构事件，例如节点启停、边解析和 Hook 结果。 |
| 实时事件缓冲 | 运行中的内存缓冲。包含结构事件和 ACP 流式消息、思考及工具增量。 |

节点会话记录由 `round.Builder` 和 Session 仓库写入。Shell 节点也用展示用 Session 保存脚本和最终输出。
运行事件日志用于结构事件回放，聊天正文通过节点 Session 历史恢复。 [Graph 运行时](../../backend/services/graph/runtime.go) · [消息存储](message-storage.md)

## 页面订阅

- 页面通过 `GET /api/v1/job/:jobId/graph-run` 重建运行状态，通过 `GET /api/v1/sessions/:sessionId/messages` 分页读取所选节点的历史。
- 活跃运行使用 `GET /api/v1/job/:jobId/graph-run/events` 接收结构变化与对话增量。结构事件触发快照更新，ACP 事件转成消息气泡与工具状态。
- Graph 进入等待输入或结束后，页面切换到普通 Job SSE。活跃 Graph 页的进度和聊天复用当前事件流。
  [Graph Handler](../../backend/cmd/web/handler/graph.go) · [Web 聊天消费](../../web/src/hooks/useJobChat.ts)

## 续传与回放

有活跃缓冲时，新订阅从缓冲尾部开始，再用快照补齐页面状态。带 `Last-Event-ID` 的重连使用先前收到的事件序号。
事件已回收或缺口超过可续传窗口时返回 `410`。Web 的 `GraphSSEClient` 会更新快照和历史，然后重新建立订阅。

运行已退出内存时，后端可按日志行偏移读取落盘的结构事件。完整节点输出仍通过历史接口读取。
[Graph 事件缓冲](../../backend/services/graph/event_buffer.go) · [Web 续传与恢复](../../web/src/utils/graph-sse-client.ts)
