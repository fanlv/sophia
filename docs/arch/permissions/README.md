# Sophia 权限与访问控制总览

Sophia 是面向可信用户的共享实例。首次使用时在 Web 创建管理员。用户通过 Cookie 会话访问私有 API，
角色控制功能，远端机器另有按用户配置的环境授权。Agent 可分配给多个账号，Job 与 Session 按账号访问。
会话收藏、阅读器文库和推送归档按账号保存。「仅聊天」账号通过分配的 Agent 使用现有执行环境。 [账号隔离方案](../../feature/feature-2026-12-31-user-isolation-and-chat-only.md)

本机文件接口按白名单访问，远端文件接口以 daemon 的授权根目录为边界。ACP、Shell 和终端以执行机器的
服务账号运行，其可访问范围由系统账号与部署环境决定。匿名查看任务、文件或推送正文时使用对应资源的只读分享凭证。

| 文件 | 范围 |
|------|------|
| [01-filesystem-whitelist.md](./01-filesystem-whitelist.md) | 本机文件白名单、远端授权根目录和阅读器范围 |
| [02-agent-workdir.md](./02-agent-workdir.md) | Agent、普通 Job、Graph 和定时任务的执行位置 |
| [03-http-api-auth.md](./03-http-api-auth.md) | Cookie、两步验证、RBAC、环境授权与 daemon 鉴权 |
| [04-im-gateway.md](./04-im-gateway.md) | 飞书和个人微信的准入、联系人和 Job 路由 |
| [05-shell-env-sanitization.md](./05-shell-env-sanitization.md) | Shell 与 Hook 继承的环境变量、工作目录和控制文件 |
| [06-file-upload-serve.md](./06-file-upload-serve.md) | 附件上传、MIME 白名单、预览与下载 |
| [07-job-sse-and-public.md](./07-job-sse-and-public.md) | Job SSE 和任务、文件、推送正文的只读分享 |
| [08-env-vars.md](./08-env-vars.md) | 与权限相关的环境变量 |
| [09-error-messages-and-tests.md](./09-error-messages-and-tests.md) | 拒绝/错误信息一览，以及覆盖这些边界的测试 |

分享链接以当前凭证为准。取消 Job 分享会撤销 Job token。撤销文件或推送正文分享会删除对应分享记录。
