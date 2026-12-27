# Agent 执行环境方案

## 目标

在 Sophia 中管理本机和通过 daemon 配对的 macOS、Linux 执行机。每个 Agent 绑定一个执行环境及其工作目录，新建 Job 选定 Agent 即可。文件、终端和 AI 执行使用同一个目标，历史任务保留实际环境和目录。

## 功能要求

### FR-1 Agent 绑定

- 每个 Sophia 实例为每个 Agent 保存一项绑定，包含稳定的 `environmentId` 和该环境内的工作目录。多个 Agent 可以使用同一个环境，各自配置目录。同一个项目需要在多台机器运行时，可以为不同环境配置 Agent。主机名和环境备注用于识别，环境 ID 用于定位。
- 新建 Agent 默认选「本机」，即 Sophia 服务所在机器。历史 Agent 的现有目录随升级归入本机。添加远端环境后，在「设置 → Agent」中显式选择环境。
- 编辑 Agent 时先选环境，再在该环境浏览和校验目录，并从其可用 Provider 和模型中配置默认值。环境和目录一起保存。切换环境时重新确认目录和 AI 默认值。未配置、离线、目录不可用和 Provider 未就绪分别显示原因。
- 名称、头像、Agent 专属指令和默认 AI 选项沿用 Memory 的共享方式。执行环境和工作目录一起存放在当前 Sophia 实例。同步到另一套 Sophia 的 Agent 由接收端设置绑定。共享的 AI 默认值在目标环境不可用时显示原因，可为本次任务选用可用项。空实例的主 Agent 使用本机和服务用户的家目录。 [现有 Agent 配置与同步规则](feature-2026-12-12-agent-management.md#fr-7-在-memory-保存和同步-agent)

### FR-2 Job 创建与 Session 继承

| 操作 | 环境来源 |
| --- | --- |
| 首页新建、群聊直接发送或 `@Agent`、`/new`、CLI 新建 | 群聊直接发送默认跟随主 Agent，`@Agent` 和其他新建入口默认跟随本次所选 Agent。Web 和 iOS 聊天框可改选执行环境，工作目录按 Agent 的配置在目标环境中确定。Provider、模型和思考级别从目标环境选择。 |
| Job 内续聊或切换环境 | 默认使用当前会话的执行记录。选择其他环境后，下一条消息在同一 Job 中新建 Session 并交接对话上下文。同一 Provider 跨环境也走交接，聊天记录显示来源和目标。选择「跟随 Agent」使用 Agent 当前绑定。 |
| 回复群聊消息、队列继续、停止和重试 | 群聊回复默认使用被引会话的环境，可改选目标。队列按受理时保存的环境和目录依次执行。历史文件链接使用原会话的环境，Job 终端使用当前会话的环境。 |
| 编辑 Agent 的环境或目录 | 跟随 Agent 的新 Job 采用新绑定。已有 Job 可通过输入框切换并接续，历史 Session 保留原环境和目录。 |

- 服务端在首次受理 Job 时核对用户看到的绑定版本，并保存 Agent 身份、实际执行绑定及采用的 Agent 专属指令版本。草稿期间绑定被改动时，发送前提示核对并保留草稿。对已受理请求的重试先返回原 Job 和执行绑定。 [创建 Job 和目录校验](../../backend/cmd/web/handler/job.go) · [创建 Session](../../backend/cmd/web/handler/ai_provider_init.go)
- 群聊文件浏览、终端、项目约定、`#` 引用及输入区的模型、额度和切号入口沿用上表的目标。回复时一律定位到原 Job。选中多个 Agent 时，打开只作用于一个目标的工具前先选定其中一个。 [Web 群聊工具](../../web/src/components/GroupChatHome.tsx) · [iOS 群聊工具](../../ios/Sophia/Features/Chat/GroupChatHomeView.swift)
- 群发为每个 Agent 单独校验绑定、Provider、模型和文件引用。引用必须匹配收件人所在环境及授权范围。跨环境引用可在核对源文件读取权限及目标授权后，经用户确认转成只读附件副本，也可以拆开发送。部分成功时只重试未确认送达的目标，复用已受理的 Job 和原消息标识。

### FR-3 执行职责与连接

```mermaid
flowchart LR
    Client["Web / iOS / sophia-cli"] --> Sophia["Sophia 服务"]
    Sophia -->|进程内调用| Local["本机 daemon 模块"]
    Sophia <-->|远端 daemon 主动建立 WSS| Remote["远端 sophia-daemon-cli"]
    Local --> LocalOps["本机 Provider / 文件 / 终端"]
    Remote --> RemoteOps["远端 Provider / 文件 / 终端"]
```

- Sophia 保存 Agent、Job、Session、消息历史、队列、定时器、Graph 运行记录和授权。Web、iOS 与业务 CLI 统一通过 Sophia 访问，实时更新沿用页面的 SSE 订阅规则。
- 本机和远端复用同一个 daemon 模块。模块负责 Provider 和 ACP 子进程、原生会话恢复、工作区文件、PTY、项目工具及脚本执行，并回传执行结果和事件。当前 Job Runner 已服务于交互对话和 Graph AI 节点，改造时从这里接入执行环境。ACP 的原生会话状态由执行端保管，Sophia 负责持久化对话历史。 [Job Runner](../../backend/cmd/web/handler/job_runner.go) · [ACP 消息与会话恢复](../arch/acp-ai-provider-message-flow.md)
- daemon 连接上报心跳、协议版本和能力。执行、文件与终端操作只发往记录中的环境。目标不可用时，保留原目标和用户输入，显示具体原因。已受理尚未派发的交互消息在 Sophia 队列中等待原环境，可以取消。运行中断线显示「重连中」，恢复后按运行 ID 核对状态并补齐未确认事件。请求重试认领同一次运行。结果无法确认时显示「状态待确认」，核实原运行状态后再决定是否重试。停止须等执行端确认，超时由执行端计时。
- 管理员按环境设置可见、执行、文件读写、分享、终端和提供商管理的授权。Sophia 同时校验现有功能权限，daemon 按授权范围再次核对环境与实际路径。新接入的远端单独授权可访问的根目录。环境详情仅向有权用户显示执行用户与路径信息。
- Provider、Shell 和终端命令使用目标环境中执行用户的系统权限。终端的起始目录只决定启动位置，命令的访问范围由系统账号及其隔离设置决定。对外错误保留操作和失败原因，关联环境与运行记录。

### FR-4 环境列表、配对与地址解析

- Web 和 iOS 在「设置 → 执行环境」列出内置的「本机」（Sophia 所在机器）和有权查看的远端。列表显示名称、主机名、操作系统、架构、执行用户、daemon 版本、在线状态、最近在线时间和 Provider 状态。详情显示能力、授权目录、关联 Agent、运行和排队任务、定时器及日志。
- 「AI 提供商账户」「环境变量」「代理」和全局 Skills 保留原设置入口，共用环境列表并可从环境详情进入。只有一个可选环境时展示其名称即可。页内选择只影响当前页面，聊天及历史任务沿用 FR-2。iOS 在当前连接的 Sophia 内选择执行环境。

#### 配对

1. 管理员在「设置 → 执行环境」生成 1 小时内有效、单次兑换的配对码。配对入口限制失败尝试。daemon 从终端提示或标准输入读取配对码，配对与连接日志对凭证脱敏。
2. daemon 对配置的 Sophia 入口发起无凭证 GET。入口可通过 HTTPS 跳转直接指定目标主机和端口，后续跳转须留在该目标的 HTTPS 来源。通过 HTTPS 校验后，daemon 才向目标发起配对请求。
3. Sophia 签发该环境专用、可撤销的设备凭证，授权范围限定为连接和回报该环境。daemon 持久保存入口地址和配对状态，并主动连回 Sophia。每次重连都从原入口发起新探测，绕开旧的 301 缓存。设备凭证仅发送给校验通过的已配对服务。配对验证使用持久的 Sophia 安装身份，健康接口当前的进程实例 ID 用于识别该次服务启动。服务地址全部来自配置和跳转结果。 [iOS 登录前的地址解析](../../ios/Sophia/Core/Networking/APIClient.swift) · [HTTP 301 与缓存行为](https://www.rfc-editor.org/rfc/rfc9110.html#name-301-moved-permanently)
4. 在同一配对下，重启、主机改名或服务换端口后继续使用原环境标识、设备凭证和运行记录。新机器配对获得独立标识，同名机器的旧任务和分享继续归属原环境。

#### 环境状态

远端停用或撤销配对前，展示受影响的 Agent、任务、终端、定时器及文件分享。

| 状态 | 行为 |
| --- | --- |
| 临时离线 | Sophia 保存的历史仍可查看。实时文件、来源文件分享和终端提示暂不可用。队列按 FR-3 等待原环境。 |
| 已停用 | 暂停新派发和实时文件访问，关闭终端并保留队列。已派发的任务可完成或手动停止。重新启用时校验原目标和当前授权。 |
| 已撤销配对 | 撤销设备凭证及后续授权，取消待派发的任务，来源文件分享失效。可联系执行端时请求停止任务和终端，再关闭连接。未确认的进程显示「状态待确认」。保留 Sophia 中的历史和原环境名称。 |

### FR-5 CLI 发布与开机自启

- 从 `cmd/sophia-daemon-cli` 构建独立程序。Git tag 触发 GitHub Release，发布 macOS 和 Linux 的 amd64、arm64 制品、摘要校验文件和安装脚本。`curl | sh` 安装识别系统与架构，支持选择发布版本，校验后替换二进制。配对状态和运行数据存于执行用户的独立状态目录。 [GitHub Release 资产链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)
- 管理员可在 Web 和 iOS 的「执行环境」设置生成含单次配对码的安装链接和终端命令。该命令默认安装 GitHub 最新正式版，连接所填的 Sophia HTTPS 入口，并注册后台自启。管理员可在生成命令前填写长期有效的入口地址。
- 普通用户安装的服务随登录启动。需要无人登录也能开机启动时，使用 `service install --boot`，系统可能要求管理员授权。`service status` 显示运行状态、自启时机和异常退出后重启状态。手动 `service stop` 后，服务会等下一次手动启动或相应的登录、开机事件。`run` 在终端临时接收任务，已有实例时只提示。运行时使用安装用户的 Provider 搜索路径，daemon 上线状态与 Provider 可用状态分别显示。 [macOS launchd](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) · [systemd 用户会话](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html)
- 正式发行版启动后定期检查官方更新，也可运行 `update` 立即检查。下载通过校验后安装，运行中的 daemon 在空闲时切换到新版本。
- `uninstall` 使用当前设备凭据取消配对，移除后台服务，等 daemon 停止后删除程序及其本机状态。Sophia 不可达时保留凭据供重试。`uninstall --local-only` 可离线卸载，可以随后从 Sophia 撤销该环境的配对。`service uninstall` 仅移除后台服务并保留配对。

#### 发布后的操作命令

```sh
curl -fsSL https://github.com/fanlv/sophia/raw/main/scripts/install-daemon.sh | sh -s -- --addr 'https://sophia.example.com/' --code '<配对码>'
sophia-daemon-cli service status
```

### FR-6 文件与终端

- 群聊与 Job 的文件浏览和终端使用 FR-2 确定的环境。Agent 目录选择器和独立文件浏览先选环境，再显示该环境的授权根目录。文件浏览和终端都显示环境名称和目录。列表、面包屑、最近目录、创建文件夹、存在性检查、搜索、预览、下载和编辑由对应环境提供。 [现有文件权限规则](../arch/permissions/01-filesystem-whitelist.md) · [Web 和 iOS 共用的文件入口](../../backend/cmd/web/handler/file_browse.go)
- **路径和资源身份。** Sophia 通过 Agent、Job、Session 或已授权的文件引用解析访问上下文。工作区文件用环境和路径共同标识。最近目录、Git 分支、存在性缓存和文件评论按环境定位。聊天中的相对路径、`#` 文件引用、Markdown 图片、行号链接与预览内相对资源使用该消息或文件的来源环境。切换 Agent 时保留各自的草稿，重新校验工作区引用，页面只采用当前目标的查询结果。 [文件引用](../../web/src/components/FileMention.tsx) · [文件预览](../../web/src/components/FilePreviewPage.tsx) · [Git 分支入口](../../backend/cmd/web/handler/agent_directory.go)
- 已打开的文件编辑器和终端固定在打开时的环境与目录。切换对话或 Agent 改绑时显示原目标并保留编辑草稿。文件操作由执行端校验符号链接解析后的路径和授权根目录。写入前核对文件版本，授权失效或文件冲突时保留编辑内容。多个任务同时使用同一实际目录时显示运行中的任务及分支，用户可为不同 Agent 绑定独立的 Git 工作树。
- Web 和 iOS 从 Agent 或 Job 打开终端时，Sophia 确认权限后在目标环境启动 PTY。键盘输入、输出、调整尺寸及退出状态经 Sophia 转发。连接或权限失效时回收对应终端进程，重开时按入口重新确认目标。文件按流转发，文件传输和终端可独立取消，对话事件继续送达。 [现有终端权限与会话入口](../../backend/cmd/web/handler/terminal.go)
- **附件与分享。** Web、iOS 分享扩展及 IM 上传的附件由 Sophia 保存，作为任务的持久输入和历史预览来源。首次执行和恢复会话时，按需在目标环境准备 Provider 可读取的附件，历史预览使用 Sophia 保存的版本。任务产物按来源环境读取或显式保存为可下载附件。公开 Job 分享仅访问该任务授权的内容，主机名和绝对路径通过有权限的私有页面展示。文件分享凭证绑定已授权的环境、文件和可用的相对资源范围，目标环境离线时提示来源暂不可用。远端文件使用同样的内容类型、内联和下载规则。 [附件路径进入 Prompt](../../backend/types/model/request.go) · [Job 文件分享](../../backend/cmd/web/handler/job_public.go) · [独立文件分享](../../backend/cmd/web/handler/file_share.go)
- Web 和 iOS 从「项目约定」入口打开目标目录中的 `AGENTS.md` 和 `AGENTS.local.md`。读取和编辑使用对应环境的文件权限，AI 提供商按其支持的方式加载项目文件。 [Web 项目文件编辑器](../../web/src/components/AgentInstructionsEditor.tsx) · [iOS 文件浏览器](../../ios/Sophia/Features/Files/AgentFilesView.swift)

### FR-7 Workflow 和定时器

- 一个 GraphRun 共用同一个环境和工作目录。手动启动用第一个开启新会话的 Prompt 所选 Agent，定时启动用计划指定的 Agent。启动前展示实际执行环境和目录。Prompt、澄清等步骤可选同环境的其他 Agent 来确定 Provider 和专属指令。继承步骤使用原 Session。启动校验和运行中编辑明确指出环境不匹配的节点。
- Shell、对话结束 Hook、Graph 节点与终点 Hook 在对应执行环境执行。`Code`、`Doc` 等路径选择器浏览该环境。脚本和 Shell 控制文件使用该环境的目录及临时空间。需要服务端资料的步骤通过已授权的附件或业务接口获取，执行输出与日志回传 Sophia。续跑读取已保存的运行绑定和节点会话，已完成的步骤按现有续跑规则处理。 [当前 Graph 启动规则](../../backend/services/graph/service.go) · [路径变量](feature-2026-06-22-graph-builtin-path-vars.md) · [任务结束 Hook](feature-2026-08-28-task-end-hook.md)
- 启用定时器时展示并保存实际执行目标，包括环境、目录、Provider 及版本、模型、适用的工作流版本及 Agent 专属指令版本。已启用的定时器使用本机保存的执行配置和时区。每次执行核验权限，环境离线时记录本次触发错误。 [定时器执行目标](../../backend/cmd/web/handler/timer_runtime.go) · [定时任务规则](feature-2026-11-27-timer-management.md)

### FR-8 升级与兼容

- 已确认来自升级前本机的 Agent、Job、Session、GraphRun、文件引用及评论迁移到 `local`，保留原目录、授权及业务 ID。历史 Job 缺少目录时，优先从同一任务的 Session 或 GraphRun 恢复。缺少可信的环境或目录时，提示缺少哪项记录，仍可查看 Sophia 保存的历史。已保存的远端标识始终保留原归属。旧历史和分享链接通过原有标识查找。
- Web、iOS、业务 CLI 和项目 Skills 的新建 Job 入口统一使用 Agent。已受理的旧请求按原请求标识返回原 Job。旧客户端的新建请求仅在 Agent 仍使用可确认的原本机绑定时兼容，若附带目录也须一致。两台机器都可以有 `/work/app`，远端或已改绑的目标须由新版客户端按 FR-2 确认实际绑定。旧文件请求缺少环境上下文时，仅接受能确认属于本机的目标。
- 工作流和定时器曾保存独立目录时，展示和 Agent 绑定的差异，确认实际目标后再创建新执行。历史子目录按执行记录读取。
- 升级已有定时器时，按本机保存的启停状态和执行目标调度。迁移可以重复运行并复用已有绑定。

### FR-9 AI 提供商账户与运行配置

- Sophia 统一维护提供商标识、名称、图标及历史展示信息。安装、升级、卸载、CLI 与 ACP 版本、模型及思考级别的探测和验证均以所选环境为准。对话中的 Provider 选择器与额度卡使用该任务的环境，目标不可用时显示该环境的实际状态。
- 「设置 → AI 提供商账户」管理所选环境的账号、登录和用量。认证与验证在目标环境进行。浏览器无法访问执行机的登录回调时，展示提供商支持的设备码方式或目标机的终端登录指引。凭据由执行机保管，Memory 共享范围限于可移植的配置。 [提供商认证](feature-2026-10-01-ai-provider-authentication.md)
- 手动与自动切号以环境和实际登录目录为范围。安装、切号、升级和卸载前显示目标环境及受影响的 Agent、任务和认证操作。按各 Provider 现有的占用规则处理活动进程。排队和恢复的对话在实际执行时使用原环境中该 Provider 当前生效的账号。每轮记录实际使用的账号标识，供有权限的用户查看。 [Codex 账号切换规则](feature-2026-10-17-codex-account-management.md)
- 模型、版本和可用性结果按环境和 Provider 区分。账户用量还按当前 Sophia 登录用户和实际提供商账号区分。环境或账号切换后，旧查询的结果只归原目标。同一订阅在多环境登录时只计一次额度。
- 环境变量、Mihomo 安装与代理设置均对目标执行机生效。`127.0.0.1` 指该执行机本身，代理可达性和 Provider 探测在该环境验证。对同一 Provider 的改动只更新对应环境的运行配置和状态。 [Provider 代理](feature-2026-11-30-ai-provider-proxy.md)

## 其他受影响功能

| 功能 | 多环境规则 | 当前入口 |
| --- | --- | --- |
| 单次 AI 生成 | 标题生成和 IM 群聊回复分别使用角色所选 Agent 的执行环境、默认 Provider、模型和思考级别。生成失败时，Job 标题沿用原有回退机制。 | [标题生成](../../backend/cmd/web/handler/job_title.go) · [单次生成](../../backend/cmd/web/handler/text_generator.go) |
| 项目与全局 Skills | 项目 Skills 的列表、补全、安装、更新和移除按 Agent 或 Job 的实际环境与目录生效，全局 Skills 使用所选环境的执行用户目录。Sophia 仓库的项目工具安装由服务主机执行。远端 Skill 或 Hook 调用 `sophia-cli` 时，使用原 Sophia 的地址及相应业务授权。配对凭证仅用于设备连接和回报。 | [Skills 入口](../../backend/cmd/web/handler/skills.go) · [CLI 连接](../../cmd/sophia-cli/client.go) |
| IM、推送和消息预设 | 新 IM 私聊默认使用角色所选 Agent 的执行环境、默认 Provider、模型和思考级别。可在私聊中通过 `/agent use` 指定 Agent，继续同一会话按原任务执行。远端生成的图片或文件从对应环境读取后，由 Sophia 投递。预设消息的文件引用按收件任务解析，推送跳转到原 Job 或 Session。Sophia 管理 IM 登录、出站队列和推送归档。 | [IM 网关](../../backend/cmd/web/handler/im_gateway.go) · [推送消息](../../backend/cmd/web/handler/push_messages.go) |
| 历史与观测 | 任务列表汇总当前 Sophia 保存的任务。所有收藏会话显示在同一列表中。定时执行记录和日志可按实际执行环境筛选。所有环境的用量统计统一保存在 Sophia 本机并汇总展示。环境停用后仍可读 Sophia 保存的记录。环境详情显示工作目录可达性、CPU、内存、磁盘、运行数量及适用的并发限制。Sophia 自身的系统统计以服务主机为目标。 | [统计](../../backend/cmd/web/handler/stats.go) |
| 存储与清理 | Sophia 管理服务主机的存储。删除任务或清理历史时，执行环境回收该任务的运行状态和临时文件，项目目录由用户管理。目标暂时离线时记录待清理状态，恢复并核对授权后处理。 | [存储](../../backend/cmd/web/handler/storage.go) |
| 服务级配置与运维 | 用户、权限、登录、Job 历史、工作流定义和 Sophia 服务升级由 Sophia 管理。环境安装、升级和重启由对应执行机的 daemon 生命周期管理。 | [服务与设置路由](../../backend/cmd/web/api.go) · [Sophia 服务重启](../../backend/services/runtime/restart.go) |

## 实施顺序

1. 建立本机环境并迁移历史记录。统一 Agent 设置、新建与续聊、文件和终端的定位，覆盖 Web、iOS、CLI 和相应 Skills。
2. 交付环境列表、授权、配对、daemon 安装与自启。联调实际 301 入口，验证远端对话、Provider 账户、文件、附件、终端和断线恢复。
3. 调整 Graph、Hook、定时器、IM、分享、Skills、统计与清理，确认审批和历史兼容后开放远端定时执行。

## 验收

- [ ] **本机用户可以直接开始对话（FR-1、FR-2、FR-8）。** 在已有实例升级后，浏览器和 iOS 显示 Agent 归属本机，选 Agent 即可新建。在 CLI 按 Agent 新建同样得到其目录。核对旧子目录任务、会话和链接的定位。
- [ ] **文件和执行目标一致（FR-1、FR-2、FR-6、FR-8）。** 在两台机器的同一路径写入不同内容。用浏览器和 iOS 直发、`@Agent` 及回复历史消息，核对文件、`#` 引用、Git 分支、文件评论、终端和历史链接命中预期环境。改绑 Agent 后分别打开旧任务和新任务。用旧客户端提交相同目录的新请求时提示确认实际绑定，已受理的请求重试仍返回原 Job。
- [ ] **群发逐个核对目标（FR-2、FR-6）。** 在浏览器和 iOS 同时 `@` 两台机器上的 Agent，检查各自的模型选项。引用其中一台机器的文件，确认另一台仅在用户确认转换后收到原文件的附件副本。让其中一个目标提交失败，重试后每个目标各收到一次消息。
- [ ] **环境可以管理并恢复连接（FR-3 至 FR-5）。** 从发布制品在 macOS 和 Linux 安装，在浏览器生成配对码。验证过期码、重复使用、重启未登录时上线、HTTPS 301 换端口重连及运行中的对话掉线重连只执行一次。在浏览器和 iOS 核对环境列表、状态、授权目录及影响范围。让远端离线、停用再恢复，核对旧任务和队列仍归原环境。撤销配对后检查终端和文件分享的状态。
- [ ] **提供商操作按环境生效（FR-3、FR-4、FR-9）。** 在两台机器配置不同的 Codex 账号和模型。在浏览器和 iOS 检查设置、聊天输入区、用量和版本。在一台切号或卸载，另一台的登录状态、运行和缓存仍对应原环境。用有任务执行权限的账号访问未获授权的目标终端或账户管理，界面禁用操作，直接请求返回权限错误。
- [ ] **远端用户可以使用项目附件和受控终端（FR-3、FR-6）。** 从 Web、iOS 和 IM 上传附件，确认所选 Provider 能读取，历史预览可访问同一份上传内容。验证文件编辑冲突时保留草稿，分享仅提供授权文件，撤销终端权限后进程退出。文件来源环境离线时，文件链接显示来源暂不可用。
- [ ] **调度按保存的目标和版本运行（FR-7、FR-8）。** 在浏览器和 iOS 对照手动和定时 Graph 的环境和目录。验证同环境 Prompt、Shell、Hook 访问同一目录，异环境节点在启动前指出冲突。定时 Prompt 和 Workflow 都记录 Agent 专属指令版本。改绑定时器使用的 Agent 后，核对定时器的启停状态及后续运行记录。
- [ ] **远端工具和历史可按环境核对（FR-3、FR-7）。** 从远端 Hook 调用 `sophia-cli`，核对请求发往原 Sophia，有业务授权才能完成操作。在浏览器和 iOS 按环境筛选任务和定时执行记录，确认 Agent 改绑后旧任务仍归到原环境。
