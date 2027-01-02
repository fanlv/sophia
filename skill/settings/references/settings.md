# Sophia 设置接口与写入格式

所有路径均以 `/api/v1` 开头。CLI 沿用登录会话、写操作的 CSRF 校验和服务端权限。`settings get`、`settings set` 和 `settings patch` 返回 JSON。文件用 `--file <path>` 指定，`--file -` 从 stdin 读取一个 JSON 对象。

## CLI 可修改的设置

| `settings` 项 | 功能 | 读取接口 → 写入接口 | `set` 请求 |
| --- | --- | --- | --- |
| `profile` | 当前账号的显示名称 | `GET /auth/me` → `PUT /auth/me` | `{"displayName":"示例用户"}` |
| `general` | 实例头像、文件和分享链接入口、交接提示词调试 | `GET /config/settings/get` → `PATCH /config/settings/general` | `avatar_url`、`file_link_origin`、`debug_handoff_prompts` 中要改的字段 |
| `language` | Web 使用的服务端语言 | `GET /config/settings/get` → `PUT /config/settings/language` | `{"language":"zh"}` 或 `{"language":"en"}` |
| `shell-notifications` | 对话和工作流完成 Hook，是否在有实时查看者时跳过 | `GET /config/settings/get` → `PATCH /config/settings/general` | `end_hook_script`、`end_hook_skip_when_watched` 中要改的字段 |
| `agent --id <agent-id>` | Agent 标题、说明、指令、环境、目录和默认 AI 提供商及模型 | `GET /agent/:id` → `PATCH /agent/:id` | `expectedVersion` 加 `title`、`description`、`instructions`、`environmentId`、`workdir`、`defaultAIProvider`、`defaultModel`、`defaultAcpMode`、`defaultThoughtLevel` 或 `avatarBase64` |
| `agent-roles` | 标题生成、群聊回复和 IM 会话分工 | `GET /config/settings/agent-roles` → `PUT /config/settings/agent-roles` | `{"agentIds":{"titleGeneration":"<agent-id>"}}`，也可用 `groupReply` 或 `imSession` |
| `message-presets` | 全局消息预设的内容、顺序、模型和思考等级 | `GET /config/message-presets/global` → `PUT /config/message-presets/global` | `{"revision":"<revision>","messages":[...]}` |
| `prompt --key <key>` | 群聊 Prompt、`SOUL`、`USER` 和 `MEMORY` | `POST /prompt/get` → `POST /prompt/save` | `{"prompt":"完整文本"}`。`--key` 接受 `group_chat_prompt`、`SOUL`、`USER` 或 `MEMORY` |
| `environment --id <environment-id>` | 执行环境的名称、图标、启停状态、授权目录和用户授权 | `GET /execution-environments/:id` → `PATCH /execution-environments/:id` | `name`、`icon`、`disabled`、`roots`、`grants` 中要改的字段。`local` 只接受 `icon` |
| `provider-env --provider <provider-id> [--env <environment-id>]` | AI 提供商的环境变量 | 本机 `GET /config/settings/get` → `PUT /config/settings/ai-provider/:provider/env`。远端 `GET /execution-environments/:id/ai-provider/env` → `PUT /execution-environments/:id/ai-provider/:provider/env` | `{"entries":[{"key":"EXAMPLE_SETTING","value":"example","enabled":true}]}` |
| `provider-proxy --provider <provider-id> [--env <environment-id>]` | 批量设置 AI 提供商的四项代理开关 | `GET`、`PUT /config/settings/ai-provider/:provider/proxy`，远端为 `GET`、`PUT /execution-environments/:id/ai-provider/:provider/proxy` | `{"bound":true}` 全部使用 Sophia 代理，`{"bound":false}` 全部直连 |
| `log-level` | 当前进程的日志等级 | `GET /logs/list?limit=1` → `POST /logs/level` | `{"level":"info"}`，也支持 `debug`、`warn`、`error` |

- `general`、`shell-notifications` 和 `agent-roles` 可只提交需要修改的字段或分工。空字符串会清除可选配置。文件链接入口只接受 HTTP 或 HTTPS origin，例如 `https://sophia.example.com`。
- `agent` 的 `expectedVersion` 取自 `get agent` 返回的 `version`。修改绑定时，`environmentId` 使用目标环境 ID，`workdir` 以目标环境为准。设置新的默认 AI 提供商时，可以同时指定其模型。
- `message-presets` 用完整数组替换预设。保留要继续使用的记录和 `id`，数组顺序决定显示顺序。记录支持 `id`、`name`、`content`、`aiProviderId`、`modelId`、`thoughtLevel`。空数组会清空列表。
- `environment` 的 `roots` 和 `grants` 各自替换对应的完整集合。`grants` 为对象，键是 Sophia 用户 ID，值是该用户的授权列表。先从目标环境详情读取现有授权，再编辑所需部分。
- `provider-env` 和 `provider-proxy` 默认操作 `local`。`set provider-env` 替换目标提供商的完整列表，`{"entries":[]}` 会清空。`get provider-proxy` 的 `bound:true` 表示四项用途都使用 Sophia 代理。远端设置需要该环境的提供商管理授权和支持此操作的 daemon。

## 修改单个环境变量

```sh
printf '%s\n' '{"key":"EXAMPLE_SETTING","enabled":false}' | sophia-cli settings patch provider-env --provider '<provider-id>' --file -
```

`patch provider-env` 在上述写入路径使用 `PATCH`，按 `key` 更新一个变量。为已有变量仅设置 `enabled` 时会保留其值。创建变量需要 `value`，省略 `enabled` 时默认启用。用 `{"key":"EXAMPLE_SETTING","remove":true}` 删除一个变量。远端使用 `--env '<environment-id>'` 选择执行环境。

## CLI 可查询的其他设置

| `settings get` 项 | 功能 | 接口 |
| --- | --- | --- |
| `environment` | 列出当前账号可见的执行环境 | `GET /execution-environments` |
| `provider-catalog [--env <environment-id>]` | 列出环境内的 AI 提供商 ID、安装和探测状态 | `GET /ai-provider/catalog` 或 `GET /execution-environments/:id/ai-provider/catalog` |
| `project-conventions` | 查看已固定的项目约定目录 | `GET /project-conventions/directories` |
| `apns` | 查看 APNs 配置状态、密钥元数据和登记设备 | `GET /system/apns` |
| `storage` | 查看服务端存储用量、路径和上一次扫描状态 | `GET /system/storage` |

## 设置页的其余功能

| 功能 | 接口或配置位置 |
| --- | --- |
| 密码和两步验证 | `PUT /auth/password`，`POST /auth/totp/{enroll,confirm,disable,recovery-codes}` |
| 用户、角色、权限 | `/users` 和 `/roles` 的查询与管理接口，`POST /users/:userId/reset-password`，`GET /permissions` |
| Agent 新建、删除、主 Agent、收藏和排序 | `POST /agent/create`，`DELETE /agent/:id`，`PUT /agent/:id/{main,favorite}`，`PUT /agent/order` |
| 项目约定固定、移除和排序 | `POST`、`DELETE`、`PATCH /project-conventions/directories` |
| Agent 可用预设、Skill 列表和维护 | `GET /config/message-presets/effective`，`GET /skills/{list,find}`，`POST /skills/{add,remove,update,install-project-tools}` |
| AI 提供商安装、更新、卸载、校验和自定义目录 | `/ai-provider` 下的 `install`、`versions`、`:provider/upgrade`、`:provider/uninstall`、`:provider/revalidate`、`custom`；远端管理目录前缀为 `/execution-environments/:id/ai-provider` |
| AI 提供商登录、账号切换、Codex 多账号和 Manus API Key | `/ai-provider/:provider/account`、`/ai-provider/:provider/authentication`、`/ai-provider/codex/accounts` 及其子路由，远端同样使用环境前缀 |
| Lark 凭据和收信人 | `GET /config/settings/get`，`POST /config/settings/save` |
| 微信扫码、注销、联系人审批和管理名单 | `/wechat/login/{start,status}`，`/wechat/{accounts,logout,pending,pending/dismiss,admin/add,admin/remove}`。已有 `sophia-cli wechat accounts --json` 支持查询微信账号 |
| APNs 密钥上传、启用、禁用、测试和删除 | `/system/apns/keys` 及其子路由。已登记设备对应 `/push/registrations/:installationId` |
| 环境配对、撤销、删除登记 | `POST /execution-environments/pairing-code`，`DELETE /execution-environments/:id`，`DELETE /execution-environments/:id/registration` |
| Sophia 代理运行和订阅管理 | `/system/ai-provider-proxy` 或 `/execution-environments/:id/proxy`，含 `operations` 和 `subscriptions/:subscriptionId` 子路由 |
| 按用途配置代理 | 设置页的「系统 → 代理配置」，对应代理路径的 `GET`、`PUT /routing` 子路由。AI 提供商用 `?provider=<id>`，用途为 `model`、`login`、`usage`、`release`。每个环境支持 `skills`、`shell` 和 `hook`，本机还支持 `apns`、`lark`、`wechat`、`icons` 和 `pricing`。设置请求示例为 `{"purpose":"usage","mode":"sophia"}`，模式为 `sophia` 或 `direct`。 |
| 存储刷新、清理和历史清理预览 | `POST /system/storage/{refresh,cleanup,history-cleanup/preview,history-cleanup}` |
| 日志查看、清空及重启 Web | `GET /logs/list`，`POST /logs/clear`，`POST /system/restart-web` |
| Web 外观和字体、iOS 显示语言和已保存的服务地址 | 对应客户端的本地偏好 |

「代理」页支持在选定执行环境使用已有的 HTTP 或 HTTPS 代理，例如 `http://127.0.0.1:7897`。`127.0.0.1` 指该环境本身。代理操作接口的 `set-external` 接受 `url` 字段，校验连接后启用地址。`stop-external` 停用并保留保存的地址。「代理配置」中勾选的功能使用当前启用的代理。
