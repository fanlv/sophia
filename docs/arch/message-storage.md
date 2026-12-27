# 消息存储

本文描述 Sophia 后端怎样保存用户消息、AI 提供商回复和工具结果。本机与远端执行共用同一套历史存储。
[实时推送](sse-event-buffer-design.md) · [历史拉取](message-pull.md)

## 一句话结论

- 会话 / Job 等**元数据**是单文件 JSON，走「临时文件 + fsync + rename」原子整写。
- **聊天消息**是 per-session 的 `.meta/messages.jsonl`，**追加为主**，截断/缝合时整文件原子重写。
- 并发写由**进程级 sessionDir 锁**串行化；读加速由**进程级 LRU 缓存**承担。
- **页面恢复**依赖 Job 快照与会话历史，进行中的流式增量在事件缓冲中。Graph 额外保存运行结构事件。
- AI 提供商在子进程中管理自己的上下文。Sophia 按保存顺序返回消息。

## 磁盘布局

路径由 `backend/types/path` 根据 `LOCAL_MEMORY` 解析。新安装的目录如下，已有安装按兼容路径解析 `quartet/`。

```
{LOCAL_MEMORY}/sophia/data/jobs/{jobID}/
├── .meta/job.json                         Job 元数据、队列与回执（单文件 JSON）
├── graph_run/events.jsonl                 图运行结构化事件（追加 JSONL，仅 graph）
└── sessions/{sessionID}/
    ├── .meta/meta.json                     Session 元数据（单文件 JSON）
    └── .meta/messages.jsonl                聊天消息（追加为主 / 重写时整写）★核心
```

| 实体 | 路径 API（`backend/types/path/path.go`） | 格式 | 写方式 |
|------|------|------|------|
| 聊天消息 | `MessagesFilePath` | JSONL，一行一条 `chatmessage.Message` | 追加为主，截断与缝合整写 |
| Session 元数据 | Session `.meta/meta.json` | 单文件 JSON | 原子整写 |
| Job 元数据 | `JobMetaFilePath` | 单文件 JSON | 原子整写 |
| 图运行事件 | `GraphRunEventsFile` | JSONL | 追加，用行号做游标 |
| IM 消息 / user-input | `im/{chatID}/YYYY-MM-DD.jsonl` 等 | 按日 JSONL | `O_APPEND` 追加 |

会话元数据记录所用 AI 提供商版本、执行环境、工作目录和 ACP Session ID。切换执行位置时，同一个 Job 下的多个
Session 分别保留其实际运行信息。消息正文和回执由后端保存，项目文件及 AI 工具会话留在对应执行机器。

## 写入路径

Sophia 使用自己的聊天消息类型，将每条消息保存为一行 JSON。

```
ACP 轮次或 Graph Shell 会话
  → backend/services/aiprovider/chatctx.ChatContextManager        编排：截断孤儿尾、追加、缝合占位
    → backend/repository/chat_context.go（chatContextRepo）   仓库：JSONL 追加 / 整文件重写
      → backend/repository/atomic.go AtomicWriteFile          原子整写（元数据 / 重写路径）
      → JSONL 追加原语（O_APPEND + fsync）             追加路径
```

三种写形态：

1. **普通追加**。助手回复和 Graph Shell 结果追加到 JSONL，写后失效缓存。
2. **BeginRun**。在同一把写锁内先处理未配对工具调用留下的尾部，再追加该轮用户消息。Graph 已预写的消息通过 `KeyPrePersisted` 跳过重复追加。
3. **全量重写**。`ReplaceMessages` 原子重写历史，`ReplacePlaceholderToolResult` 用实际工具结果替换对应的占位记录。

Job / Session 元数据写：各自 `Save` 做 `json.Marshal` → `AtomicWriteFile` 整文件原子重写；Job 侧还有持久化重试与回滚（见「持久化失败」）。

## 原子性与并发锁

**原子整写**（`backend/repository/atomic.go:27` `AtomicWriteFile`）：同目录建临时文件 → 写 → fsync → rename → 再 fsync 父目录。crash 后要么旧要么新，无中间态。JSONL 追加靠 `O_APPEND` + fsync，单进程内不会撕裂行（但不是「整批多行」原子，靠上层 session 锁串行化）。

**三层锁，粒度不同：**

1. **聊天上下文文件锁（最关键）** — `backend/repository/session_locks.go`。进程级全局注册表 `sessionFileLocks`，**按 sessionDir 分键**（`session_locks.go:33`）。原因：acp / shell / web-reload 会各建不同的 `chatContextRepo` 实例但指向同一目录，per-instance 锁无法串行化跨实例的「读-改-写」，会丢消息。锁体是 **ctx 感知的读写锁** `ctxRWMutex`（`session_locks.go:72`）：读用 `RLock`，追加/重写/缝合用 `Lock`；`acquireLock`（`session_locks.go:98`）让加锁与 `ctx.Done()` 竞争，persist 超时能及时解绑而不是无限阻塞在慢盘上。`WithLock`（`chat_context.go:153`）暴露免重复加锁的句柄，让「截断→追加」在一把写锁内原子完成。锁永不回收（单用户，泄漏可忽略）。
2. **每实体 Save 分片锁** — Session / Job 仓库各用 64 路 `sync.Mutex`（FNV(id) 取模），让不同实体 Save 互不阻塞、同一实体 Save 串行。
3. **Job service 持久化分片锁** — `backend/services/job` 用 64 路分片锁串行化「DeepCopy + Save」，并有严格锁序（persist 分片锁 → `s.mu` → run-resource 锁，禁止反向嵌套）。

## 去重与幂等

`messages.jsonl` 逐行存储 `chatmessage.Message`。`msgextra.KeyMsgID`（`msg_id`）将历史条目与事件关联，发送幂等由 Job 回执管理。历史写入通过以下机制保持一致。

- **`KeyPrePersisted`**：graph 节点入队时已写盘，BeginRun 检测到全部预写即跳过追加。
- **占位符缝合**（`ReplacePlaceholderToolResult`）：dedup key = `ToolCallID` + 占位标记；真结果晚到时原地替换而非新增一行，避免占位与真结果并存。
- **孤儿尾截断**：新一轮前清掉 SIGKILL/panic/写失败残留的未配对尾段。

## 损坏与恢复

- **`messages.jsonl` 逐行容错**：读时（`loadAllMessagesLocked` `chat_context.go:203`）遇到无法解析的行 Warn 后跳过；`ReplacePlaceholderToolResult` 对坏行原样保留、绝不重写丢弃（否则一处局部损坏会被整文件重写永久放大成历史丢失）。
- **单文件 JSON**：settings / recent-dirs 等解析失败时 `backupCorruptFile` 改名备份为 `<path>.corrupt.<ns>` 再重建；但 `job.json` / `meta.json` 解析失败是直接返回 error（`LoadAll` 对单个坏 job 记 Error 后跳过，不阻塞其它）。
- **进程重启恢复**。启动时标记中断的 Job 和相应消息回执。已保存的历史和待发队列项由 Job 仓库加载。 [恢复入口](../../backend/services/job/executor_store.go)

## 内存缓存

`backend/repository/chat_context_cache.go` 是进程级、字节受限的 LRU，缓存已解析的 `[]*chatmessage.Message`。

- 键 = 文件绝对路径；有效性用 `(size, mtime)` 校验，不匹配即 miss，绝不返回过期内容。
- 默认预算 64 MiB，由 `SOPHIA_MESSAGES_CACHE_BYTES` 覆盖，设 0 关闭。单会话超预算时直接读取文件。
- 写路径（append/replace/stitch）写完显式 invalidate，作为 mtime 亚秒粒度别名的兜底。
- **持久化是唯一事实源，缓存只是读加速**：长会话的 jsonl 可达数 MB，web reload / SSE reconcile 每次都读整段历史，反复 Unmarshal 会主导繁忙 job 的加载耗时。

## 已知坑

- **多实例同 session 丢消息**：必须用进程级 sessionDir 锁而非实例锁（`session_locks.go:8` 注释）。
- **ACP 漂移检查**。占位替换可能保持行数相同，因此 `MessagesFingerprint` 同时检查条数和内容哈希。Sophia 保存同步指纹，在会话发生漂移时调整基线并按恢复流程处理 ACP 会话。 [ACP 会话](acp-ai-provider-message-flow.md)
- **JSONL 追加非「多行原子」**：靠 session 写锁 + 单进程 `O_APPEND` 串行保证。
- **持久化失败分级**：recovery-critical 写失败回滚 run 态；best-effort 写失败只记降级警告、不重试（防磁盘满时放大 IO）。

## 关键文件

| 角色 | 文件 |
|------|------|
| 路径规则 | `backend/types/path/path.go` |
| 原子写 | `backend/repository/atomic.go` |
| 聊天上下文仓库 | `backend/repository/chat_context.go` |
| Session 锁 | `backend/repository/session_locks.go` |
| 消息缓存 | `backend/repository/chat_context_cache.go` |
| 编排层 | `backend/services/aiprovider/chatctx/manager.go` |
| Session / Job 仓库 | `backend/repository/session.go`、`backend/repository/job.go` |
| Job service 持久化 | `backend/services/job/executor_store.go`、`executor_persist.go` |
