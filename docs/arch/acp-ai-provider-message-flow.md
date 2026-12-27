# 从对话发送到 ACP 执行

本文描述首页和普通 Job 的消息怎样进入 ACP 会话。Graph 节点也复用 ACP 执行层，运行状态走 Graph 事件流。
[消息与 SSE 总览](message-to-sse-pipeline.md) · [Graph 事件流](graph-run-message-storage-and-live-flow.md)

## 创建与发送

1. Web 的 `GroupChatHome` 或 iOS 对话首页先确定 Agent、AI 配置和执行位置。新对话通过 `POST /api/v1/job/create`
   创建交互 Job，然后通过 `POST /api/v1/job/:jobId/message` 发送。已有任务继续使用同一个发送接口。
2. `JobMessage` 校验会话、目标环境和目录，将消息受理为本轮任务或持久队列项。消息 ID 用于幂等和回执查询。
   交互任务更换环境、目录或 AI 提供商时在同一个 Job 下建立新 Session，按会话设置交接前文。
3. `RunIteration` 从 Session 记录读取实际工作目录与执行环境。`runACPInternal` 解析该 Session 保存的 AI 提供商
   ID 与版本，同时准备 Agent 说明和必要的会话交接内容。 [发送入口](../../backend/cmd/web/handler/job_message.go) · [执行入口](../../backend/cmd/web/handler/ai_provider_run.go)

## 进程与 Session

Sophia 在本机启动 ACP 子进程。远端环境由 `withExecutionEnvironment` 提供 ACP 传输，daemon 在目标目录启动
对应工具并转发其标准输入输出。ACP 初始化、Session 恢复、prompt 发送和事件解析仍由后端复用。
远端发送所需的上传附件先在目标机准备，再将可用的路径写入 prompt。 [远端 ACP](../../backend/services/environments/acp.go) · [目标环境接线](../../backend/cmd/web/handler/environments.go)

ACP 实例缓存以 Agent、Job 和 Session 为键。lease 在使用过程中保护实例，容量受 `SOPHIA_MAX_ACP_AI_PROVIDERS`
约束。Sophia 的 Session ID 用于读取历史与识别 SSE 事件。ACP Session ID
由工具产生并保存在 Session 元数据中。连接中断后优先用 `session/resume` 或 `session/load` 恢复工具上下文。
[ACP 实例缓存](../../backend/services/aiprovider/acp/manager.go) · [ACP 会话](../../backend/services/aiprovider/acp/ai_provider.go)

## 单轮执行与恢复

- 先取得会话和连接的运行许可，再注册该轮事件处理器，最后发送 `session/prompt`。不同轮次的清理与发送串行执行。
- 会话历史文件用于 UI 展示。内容指纹用于识别历史写入变化，工具自身的 ACP Session 提供续聊上下文。
  遇到并发占用或恢复错误时在现有会话边界处理。
- ACP 的 `session/update` 将消息、思考、工具调用与用量交给 `round.Builder`。它发布前端事件并保存会话历史。
  普通 Job 与 Graph 分别使用各自的事件缓冲。 [ACP 协议](../../backend/pkg/acp) · [轮次聚合](../../backend/services/aiprovider/round/builder.go)
