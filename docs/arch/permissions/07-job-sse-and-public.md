# 07 · Job SSE 与公开分享

## 已登录的 SSE

`GET /api/v1/job/:jobId/events` 和 `GET /api/v1/job/:jobId/graph-run/events` 在连接时校验
Cookie、读取权限与 Job 归属。流式发送期间会检查登录状态与当前权限。「仅聊天」角色可以订阅自己对话的普通 Job 事件。快照和历史使用相同的归属校验。
SSE 用 `Last-Event-ID` 续传，续点失效时客户端根据快照和历史恢复。
[事件流设计](../sse-event-buffer-design.md)

## Job 分享

`/api/v1/public` 下的 Job 路由由 `shareTokenMiddleware` 校验 URL 中的 `shareToken`。
有效凭证可使用以下 GET 接口，范围限定为分享的 Job。

| 路径（相对于 `/api/v1/public`） | 读取内容 |
| --- | --- |
| `/job/:jobId`、`/job/:jobId/messages` | Job 快照与消息历史 |
| `/sessions/:sessionId/messages` | 属于该 Job 的 Session 消息 |
| `/job/:jobId/events` | 普通事件流 |
| `/job/:jobId/graph-run`、`/job/:jobId/graph-run/events`、`/job/:jobId/graph-run/hooks` | Graph 状态、事件和 Hook 结果 |
| `/job/:jobId/ai-providers/:aiProviderId/icon` | Job 使用的 AI 提供商图标 |
| `/serve-file` | Job 会话目录或其历史引用的上传文件 |

公开 SSE 在握手及发送期间检查分享凭证。取消分享会撤销 Job token，已连接的公开事件流随即失去读取权限。公开连接排除在实时查看者的统计之外。
[路由注册](../../../backend/cmd/web/api.go) · [Job 文件与历史范围](../../../backend/cmd/web/handler/job_public.go)

## 文件与推送正文分享

`GET /api/v1/public/file-preview/read-file` 和 `GET /api/v1/public/file-preview/serve-file`
使用独立的 `fileShareToken`。文件分享记录绑定目标文件和执行环境。预览引用的资源按共享文件所在目录验证，
远端资源由来源环境提供。推送的分享记录绑定归档账号和消息，预览范围为正文。创建、撤销分享或调用写入动作需要登录及相应权限。
[文件与推送分享处理](../../../backend/cmd/web/handler/file_share.go)
