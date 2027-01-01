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
[远端 ACP](../../backend/services/environments/acp.go) · [目标环境接线](../../backend/cmd/web/handler/environments.go)

ACP 实例缓存以 Agent、Job 和 Session 为键。lease 在使用过程中保护实例，容量受 `SOPHIA_MAX_ACP_AI_PROVIDERS`
约束。Sophia 的 Session ID 用于读取历史与识别 SSE 事件。ACP Session ID
由工具产生并保存在 Session 元数据中。连接中断后优先用 `session/resume` 或 `session/load` 恢复工具上下文。
[ACP 实例缓存](../../backend/services/aiprovider/acp/manager.go) · [ACP 会话](../../backend/services/aiprovider/acp/ai_provider.go)

## 本轮附件

Web 和 iOS 先将附件上传到 Sophia，再随消息发送附件元数据。后端保留原始记录用于历史展示和幂等校验。
发送 `session/prompt` 时，后端把本轮上传的文件和图片转为 [ACP 文件引用](https://agentclientprotocol.com/protocol/v1/content)。
正文里手写的路径仍是文字。

- 本机工具收到指向上传文件的 `resource_link`。远端工具收到目标机器上的文件引用，daemon 先按内容摘要暂存文件，单文件上限为 64 MiB。
- `manus-acp` 只从指定的附件目录读取文件，上传到 Manus 后用文件 ID 提交任务。切换到 Manus 时，引用的历史消息只列出旧附件名称。
- 若 `manus-acp` 或远端 daemon 尚不支持指定附件目录，Sophia 使用 ACP 内嵌资源传送本轮附件，单文件最多 20 MiB，每轮最多 40 MiB。超限时发送失败。

[附件处理](../../backend/cmd/web/handler/environment_attachments.go) · [ACP 内容块](../../backend/pkg/acp/attachments.go)

## Manus 设备、产物与积分

在运行 Manus 的执行环境中，将 [`manus-acp` 升级到 0.2.1](https://github.com/fanlv/manus-acp/releases/tag/v0.2.1) 或更高版本。该版本兼容数字和字符串形式的时间戳，升级后可继续使用已有会话。

从 [0.3.0](https://github.com/fanlv/manus-acp/releases/tag/v0.3.0) 起，Sophia 调用 `manus-acp latest-version` 查询最新稳定版，调用 `manus-acp upgrade` 更新当前程序。旧版仍可通过安装脚本升级。查询版本只读取 GitHub 发布信息。

检查版本、安装和升级时，优先使用 Manus 已配置的代理。未单独配置时，若执行环境的 Sophia 代理已启用且就绪，这些操作会自动使用它，并保留 `NO_PROXY` 规则。对话和账号请求仍沿用 Manus 的代理设置。

若任务中断，Sophia 会显示适配器返回的具体原因和恢复提示。在原会话单独发送 `/manus sync` 即可接着获取进度，无需重发提示词或附件。已收到全部回复时，Sophia 会提示同步完成。

新建对话时，模型配置中的设备选项对应 ACP 的 `execution_device`。Sophia 将设备标识存入会话的 `acpMode`，首次发送前由适配器核验目标。任务创建后更换设备需另建会话。

Manus 输出的 HTTPS 文件引用由后端保存到任务的会话目录。文件沿用任务的查看权限，远端任务的产物也从 Sophia 主机读取。单文件自动保存上限 64 MiB，每轮累计 256 MiB。下载失败时保留临时链接。

回复页脚显示适配器上报的累计积分及可计算的本轮变化。手动刷新账号用量时，由所选执行环境的 `manus-acp` 查询身份、可用积分和最近十条积分变动。

## 单轮执行与恢复

- 先取得会话和连接的运行许可，再注册该轮事件处理器，最后发送 `session/prompt`。不同轮次的清理与发送串行执行。
- 会话历史文件用于 UI 展示。内容指纹用于识别历史写入变化，工具自身的 ACP Session 提供续聊上下文。
  遇到并发占用或恢复错误时在现有会话边界处理。
- ACP 的 `session/update` 将消息、思考、工具调用与用量交给 `round.Builder`。它发布前端事件并保存会话历史。
  普通 Job 与 Graph 分别使用各自的事件缓冲。 [ACP 协议](../../backend/pkg/acp) · [轮次聚合](../../backend/services/aiprovider/round/builder.go)
