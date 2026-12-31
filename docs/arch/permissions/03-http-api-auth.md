# 03 · HTTP API 鉴权

## 1. 用户会话

- 用户私有路由由 `sessionAuthMiddleware` 校验 `quartet_session` Cookie。
- Cookie 是 host-only、HttpOnly、SameSite=Strict；HTTPS 请求增加 Secure。
- Cookie 只保存随机会话值，服务端仅保存摘要、用户 ID 和 CSRF 值。
- 服务端会话在服务重启后继续有效，直到主动退出或撤销。客户端按 Cookie 有效期保留凭据。无效会话返回 401，已登录但缺少路由权限返回 403。
- Web 和 iOS 收到 401 后返回登录页面。
- 用户停用、删除或重置密码时撤销其全部会话。
- `/api/v1/auth/me` 是轻量登录态探测接口，不触发 AI 提供商探测。

## 2. 初始化与登录

- `/api/v1/health` 匿名可访问，通过 `authState` 返回 `uninitialized`、`ready` 或 `recovery`。
- `uninitialized` 状态下，`POST /api/v1/auth/init` 创建首个管理员。
- `POST /api/v1/auth/login` 验证用户名和密码。同一账号或客户端 IP 连续失败会触发短时锁定。
- 开启两步验证的用户提交正确密码后会收到 `428` 登录挑战，通过 `/api/v1/auth/login/totp` 验证动态码。恢复流程先校验恢复码，再确认新验证器。绑定验证器后，当前登录换发会话，其他会话撤销。 [账号恢复](../../../README.zh-CN.md#配置)
- 认证配置损坏或缺少有效管理员时进入 `recovery`，不重新开放匿名初始化。

## 3. 权限

私有业务路由在注册时声明权限 ID。用户可绑定多个角色，有效权限由各角色及其权限依赖合并。
执行、文件、终端和 AI 提供商等远端操作还需检查环境授权。普通用户需具有该远端环境的 `view`
和对应操作授权，系统管理员按管理权限访问。 [路由](../../../backend/cmd/web/api.go) · [权限定义](../../../backend/services/auth/service.go) · [环境授权](../../../backend/services/environments/service.go)

Agent 由实例管理。Job 及其消息历史按登录账号读取。「仅聊天」角色可以执行分配给该账号的 Agent，并访问自己的聊天。

## 4. CSRF

Cookie 会自动随请求发送，因此所有修改状态的私有请求必须携带当前会话对应的 `X-CSRF-Token`。该值由登录、初始化和 `/api/v1/auth/me` 返回。GET、HEAD、OPTIONS 和 SSE 握手不要求该请求头。

## 5. 公开分享与 daemon

- `/api/v1/public/*` 使用 Job 的 `shareToken` 或文件、推送正文的 `fileShareToken`，开放匹配资源的只读接口。 [分享范围](07-job-sse-and-public.md)
- 管理员通过私有 API 生成一次性配对码。daemon 通过 `/api/v1/execution/*` 配对，以环境 ID 和设备凭据连接、打开执行流或取消配对。安装入口使用 HTTPS，反向代理需要转发 WebSocket 的 HTTP/1.1 Upgrade。 [daemon 管理入口](../../../backend/cmd/web/handler/environments.go)

## 6. CORS 与监听地址

- 默认同源访问。跨域来源由 `SOPHIA_CORS_ORIGINS` 显式配置。
- Cookie 登录的跨域部署还必须允许 credentials，且来源不能使用通配符。
- `SOPHIA_LISTEN_ADDR` 可以覆盖监听地址。Cookie 的 Secure 属性依赖直接 TLS 或可信代理的 HTTPS 转发标记。
- 反向代理默认只信任回环地址。用 `SOPHIA_TRUSTED_PROXIES` 配置提供转发头的代理 IP 或网段。两步验证和 daemon 接口支持代理终止 TLS 后使用 HTTP 转发到后端。 [部署配置](08-env-vars.md)
