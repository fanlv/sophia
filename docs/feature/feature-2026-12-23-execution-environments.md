# Agent 执行环境方案

## 目标

Agent 绑定一个执行环境和该环境中的工作目录。新建 Job 选定 Agent 即可开始，目录在 Agent 设置中维护。Sophia 自带本机环境，额外的 macOS 或 Linux 执行机可通过 daemon 配对接入。文件、终端和 AI 执行按同一份绑定定位，历史任务可以查到实际操作过的机器和目录。

## 功能要求

### FR-1 Agent 绑定

- 每个 Sophia 实例为每个 Agent 保存一项绑定，包含稳定的 `environmentId` 和该环境内的工作目录。多个 Agent 可以使用同一个环境，各自配置目录。主机名和环境备注用于识别，环境 ID 用于定位。
- 新建 Agent 默认选「本机」，即 Sophia 服务所在机器。历史 Agent 的现有目录随升级归入本机。添加远端环境后，在「设置 → Agent」中显式选择环境。
- 编辑 Agent 时先选环境，再在该环境浏览和校验目录，并从其可用 Provider 和模型中配置默认值。环境和目录一起保存。切换环境时重新确认目录和 AI 默认值。未配置、离线、目录不可用和 Provider 未就绪分别显示原因。
- 名称、头像、专属 `AGENTS.md` 和默认 AI 选项沿用 Memory 的共享方式。执行环境和工作目录一起存放在当前 Sophia 实例的状态中。同步到另一套 Sophia 的 Agent 由接收端设置自己的绑定。空实例的主 Agent 使用本机和服务用户的家目录。 [现有 Agent 配置与同步规则](feature-2026-12-12-agent-management.md#fr-7-在-memory-保存和同步-agent) · [Agent 配置模型](../../backend/types/model/agent.go)

### FR-2 Job 创建与 Session 继承

| 操作 | 环境来源 |
| --- | --- |
| 首页新建、群聊直接发送或 `@Agent`、`/new`、CLI 新建 | 服务端按本次选定的 Agent 读取当前绑定。新建界面只读显示环境和目录。Provider、模型和思考级别由 Agent 默认值预填，可在目标环境选用可用选项。 |
| Job 内新建 Session、切换 Provider 后开启 Session | 从 Job 的执行记录继承环境和目录。Session 保存本次使用的 Provider 及版本。 |
| 回复群聊消息、续聊、队列继续、停止和重试 | 以原 Job 和 Session 的执行记录定位。任务目录、文件链接和终端使用同一记录。 |
| 编辑 Agent 的环境或目录 | 新 Job 采用新绑定。已有 Job 按创建时保存的绑定执行，操作前重新校验对应环境和路径的访问权限。 |

服务端在首次受理 Job 时核对用户看到的绑定版本，并保存 Agent 身份、指令及实际执行绑定。草稿期间绑定被改动时，发送前提示核对并保留草稿。收到已受理请求的重试时，直接返回原 Job 和执行绑定。需要改到另一台机器继续工作时，选择绑定了目标环境的 Agent 新建 Job。 [创建 Job 和目录校验](../../backend/cmd/web/handler/job.go) · [群聊会话定位](../../backend/cmd/web/handler/group_chat.go) · [创建 Session](../../backend/cmd/web/handler/ai_provider_init.go)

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
- daemon 连接上报心跳、协议版本和能力。新建任务若目标不可用，反馈具体原因并保留输入。已受理尚未派发的交互消息在 Sophia 队列中等待原环境。运行中断线显示「重连中」，恢复后按运行 ID 核对状态并补齐未确认事件。请求重试认领同一次运行。结果无法确认时显示「状态待确认」，核实原运行状态后再决定重试。停止须等执行端确认，超时由执行端计时。
- 用户对 Agent、任务、文件、分享和终端的操作由 Sophia 校验现有权限，daemon 按授权范围再次确认环境与目标路径。远端以配对用户的系统身份执行，Provider 和终端使用该身份的系统权限。对外错误保留操作与失败原因，关联环境和运行记录。

### FR-4 配对与地址解析

1. 管理员在「设置 → 执行环境」生成有有效期、单次兑换的配对码。配对入口限制失败尝试。daemon 从终端提示或标准输入读取配对码，配对与连接日志对凭证脱敏。
2. daemon 对配置的 Sophia 入口发起无凭证 GET，支持通过 `301 Location` 发现真实服务地址。同一可信主机可变更端口。跳到其他主机名时，首次配对由操作者确认目标。后续接入新主机名也需确认。通过 HTTPS 校验后，才向目标发起配对请求。
3. Sophia 签发该环境专用、可撤销的设备凭证，授权范围限定为连接和回报该环境。daemon 持久保存入口地址、受信目标和配对状态，并主动连回 Sophia。每次重连都从原入口发起新探测，绕开旧的 301 缓存。设备凭证仅发送给校验通过的已配对服务。配对验证使用持久的 Sophia 安装身份，健康接口当前的进程实例 ID 用于识别该次服务启动。服务地址全部来自配置和跳转结果。 [iOS 登录前的地址解析](../../ios/Sophia/Core/Networking/APIClient.swift) · [HTTP 301 与缓存行为](https://www.rfc-editor.org/rfc/rfc9110.html#name-301-moved-permanently)
4. 环境列表展示名称、主机名、操作系统、架构、daemon 版本、在线状态、最近在线时间、能力和 Provider 状态。停用前显示受影响的 Agent 和定时器。撤销配对关闭连接和执行授权，保留历史任务及其环境名称。已有配对凭证和运行状态可随同一安装重启继续使用。

### FR-5 CLI 发布与开机自启

- 从 `cmd/sophia-daemon-cli` 构建独立程序。Git tag 触发 GitHub Release，发布 macOS 和 Linux 的 amd64、arm64 制品、摘要校验文件和安装脚本。`curl | sh` 安装识别系统与架构，支持选择发布版本，校验后替换二进制。配对状态和运行数据存于执行用户的独立状态目录。 [GitHub Release 资产链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)
- CLI 提供配对、前台运行、服务安装、启动、停止、状态、日志和卸载。macOS 以系统级 LaunchDaemon 开机启动，Linux 首版使用 systemd 系统服务。注册服务使用管理员权限，运行使用配对的普通用户和明确的 Provider 搜索路径。daemon 上线与 Provider 可用分别显示，钥匙串或登录凭据不可用时报告 Provider 的实际状态。 [macOS launchd](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) · [systemd 服务运行身份](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#User=)

#### 发布后的操作命令

```sh
curl -fsSL https://github.com/fanlv/sophia/releases/latest/download/install-daemon.sh | sh
sophia-daemon-cli pair --server https://sophia.example.com/
sophia-daemon-cli service install
sophia-daemon-cli service status
```

### FR-6 文件与终端

- **目录浏览和文件读写。** Agent 页面用当前绑定，Job 页面用历史执行绑定，新建 Agent 的目录选择器用已选环境的授权根目录。列表、面包屑、最近目录、创建文件夹、存在性检查、搜索、预览、下载和编辑由对应环境提供。执行端按实际路径、符号链接和允许的根目录校验。写入遇到文件版本冲突时提示重新读取，保留编辑内容。 [现有文件权限规则](../arch/permissions/01-filesystem-whitelist.md) · [Web 和 iOS 共用的文件入口](../../backend/cmd/web/handler/file_browse.go)
- **路径和资源身份。** Sophia 通过 Agent、Job、Session 或已授权的文件引用解析访问上下文。工作区文件用环境和路径共同标识。最近目录、Git 分支、存在性缓存和文件评论按环境定位。聊天中的相对路径、`#` 文件引用、Markdown 图片、行号链接与预览内相对资源使用该消息或文件的来源环境。切换 Agent 时保留各自的草稿，重新校验工作区引用，页面只采用当前目标的查询结果。 [文件引用](../../web/src/components/FileMention.tsx) · [文件预览](../../web/src/components/FilePreviewPage.tsx) · [Git 分支入口](../../backend/cmd/web/handler/agent_directory.go)
- **终端。** Web 和 iOS 从 Agent 或 Job 打开时，Sophia 确认权限后在目标环境启动 PTY。终端标题展示主机和起始目录，键盘输入、输出、调整尺寸及退出状态经 Sophia 转发。连接或权限失效时回收对应终端进程。重开时按入口重新确认目标。文件按流转发，文件传输和终端可独立取消，对话事件继续送达。 [现有终端权限与会话入口](../../backend/cmd/web/handler/terminal.go)
- **附件与分享。** Web、iOS 分享扩展及 IM 上传的附件由 Sophia 保存，作为任务的持久输入和历史预览来源。首次执行和恢复会话时，按需在目标环境准备 Provider 可读取的附件，历史预览使用 Sophia 保存的版本。任务产物按来源环境读取或显式保存为可下载附件。公开 Job 分享仅访问该任务授权的内容，主机名和绝对路径通过有权限的私有页面展示。文件分享凭证绑定已授权的环境、文件和可用的相对资源范围，目标环境离线时提示来源暂不可用。远端文件使用同样的内容类型、内联和下载规则。 [附件路径进入 Prompt](../../backend/types/model/request.go) · [Job 文件分享](../../backend/cmd/web/handler/job_public.go) · [独立文件分享](../../backend/cmd/web/handler/file_share.go)

### FR-7 Workflow 和定时器

- 一个 GraphRun 共享同一个执行环境和工作目录，以便 AI 和 Shell 步骤使用同一批工作区文件。手动启动沿用第一个开启新会话的 Prompt 所选 Agent 作为运行 Agent，启动前展示其环境和目录。Prompt、澄清等步骤可以选同环境的其他 Agent 来确定 Provider 和专属指令，继承步骤使用原 Session。启动校验和运行中编辑明确指出环境不匹配的节点。
- Shell、对话结束 Hook、Graph 节点与终点 Hook 在对应执行环境执行。`Code`、`Doc` 等路径选择器浏览该环境。脚本和 Shell 控制文件使用该环境的目录及临时空间。需要服务端资料的步骤通过已授权的附件或业务接口获取，执行输出与日志回传 Sophia。续跑读取已保存的运行绑定和节点会话，已完成的步骤按现有续跑规则处理。 [当前 Graph 启动规则](../../backend/services/graph/service.go) · [路径变量](feature-2026-06-22-graph-builtin-path-vars.md) · [任务结束 Hook](feature-2026-08-28-task-end-hook.md)
- Prompt 和 Workflow 定时器从计划的 Agent 解析环境与目录。启用时和「立即运行」前展示实际执行目标。审批包含环境、目录、Provider 和工作流版本等现有执行条件。Agent 改绑或目录变化时，后续触发进入「待确认」。已受理的任务使用已批准的配置。原环境离线时记录本次触发错误。定时 Workflow 的节点校验和手动启动采用同一环境约束。 [定时器执行目标](../../backend/cmd/web/handler/timer_runtime.go) · [定时任务审批规则](feature-2026-11-27-timer-management.md)

### FR-8 升级与兼容

- 缺少环境标识的 Agent、历史 Job、Session、GraphRun、文件引用及评论按 `local` 解释，原目录和各业务 ID 作为迁移依据。历史 Job 缺少目录时，优先从同一任务的 Session 或 GraphRun 记录恢复，仍无法确定则显示「目录未记录」。明确保存的远端标识即使暂不可用也保有原归属。旧历史和分享链接通过原有标识查找。
- Web、iOS、业务 CLI 和项目 Skills 的新建 Job 入口统一使用 Agent。已受理的旧请求仍可按原幂等标识查询。新提交的旧客户端请求如附带与 Agent 目录一致的目录，可作为兼容输入接受。目录不同则提示调整 Agent 或升级客户端。工作流和定时器曾保存独立目录时，展示和 Agent 绑定的差异，确认实际目标后再创建新执行。历史子目录按执行记录读取。
- 升级已有定时器时，能确认环境和实际目录等执行条件相同的审批可沿用。执行目标改变的计划按「待确认」处理。迁移可以重复运行并复用已有绑定。

## 其他受影响功能

| 功能 | 多环境规则 | 当前入口 |
| --- | --- | --- |
| Provider 目录、安装和认证 | 目录标识与版本供 Sophia 统一选用。探测、安装、升级、卸载、登录、模型能力、ACP 模式、凭据、Codex 账号切换及订阅用量以环境为单位。界面先定位环境，再执行管理动作。 | [路由与权限](../../backend/cmd/web/api.go) · [Codex 账号](../../backend/cmd/web/handler/codex_accounts.go) |
| Provider 环境变量和代理 | 用目标环境的配置、可执行文件和代理连接模型。配置和探测结果按环境及 Provider 归属，密钥由执行机保管。代理可达性以目标机检查为准。 | [运行环境解析](../../backend/services/aiprovider/runtimeenv/resolver.go) · [Provider 代理](feature-2026-11-30-ai-provider-proxy.md) |
| 单次 AI 生成 | Job 标题在 Job 环境解析配置的标题 Provider，不可用时使用现有标题回退。无 Job 的 IM 快捷回复使用接收 Agent 的环境。 | [标题生成](../../backend/cmd/web/handler/job_title.go) · [单次生成](../../backend/cmd/web/handler/text_generator.go) |
| 项目与全局 Skills | 项目 Skills 的列表、补全、安装、更新和移除按 Agent 或 Job 所在环境与项目目录生效。全局 Skills 使用所选环境的执行用户目录。Sophia 仓库的项目工具安装由服务主机执行。 | [Skills 入口](../../backend/cmd/web/handler/skills.go) |
| IM、推送和消息预设 | 新 IM 会话用绑定或所选 Agent，继续同一会话按原任务执行。远端生成的图片或文件从对应环境读取后，由 Sophia 投递。预设消息按 Agent 归属，其中的文件引用在执行时按该任务解析。Sophia 管理 IM 登录、出站队列和推送归档。 | [IM 网关](../../backend/cmd/web/handler/im_gateway.go) · [推送消息](../../backend/cmd/web/handler/push_messages.go) |
| 统计、日志、存储和清理 | Sophia 按 Agent、任务和实际执行环境记录对话用量。环境详情呈现该机状态、工作区可达性和 daemon 日志。Sophia 系统统计和存储清理针对服务主机。删除任务或清理历史时，执行环境回收对应的运行状态和任务临时文件，项目目录由用户管理。 | [统计](../../backend/cmd/web/handler/stats.go) · [存储](../../backend/cmd/web/handler/storage.go) |
| 服务级配置与运维 | 用户、权限、登录、Job 历史、工作流定义和 Sophia 服务升级由 Sophia 管理。环境安装、升级和重启由对应执行机的 daemon 生命周期管理。 | [服务与设置路由](../../backend/cmd/web/api.go) · [Sophia 服务重启](../../backend/services/runtime/restart.go) |

## 实施顺序

1. **先在本机切换绑定与执行入口。** 建立 `local`、迁移历史记录，打通 Agent 设置、Job 创建及续聊、文件和终端。同步调整 Web、iOS、CLI 和相应 Skills。
2. **打通远端闭环。** 交付 CLI 安装、系统自启和配对，联调真实 301 入口的长连接，验证远端对话、Provider、目录浏览、附件、文件预览、终端和断线恢复。
3. **切换调度及外围入口。** 对齐 Graph、Hook、定时器、IM、分享、Skills、统计与清理，确认审批和历史兼容后开放远端环境用于定时执行。

## 验收

- [ ] **本机用户可以直接开始对话（FR-1、FR-2、FR-8）。** 在已有实例升级后，浏览器和 iOS 显示 Agent 归属本机，选 Agent 即可新建。在 CLI 按 Agent 新建同样得到其目录。核对旧子目录任务、会话和链接的定位。
- [ ] **用户可以在不同机器使用同一路径（FR-1、FR-2、FR-6）。** 两台机器建同名目录和文件，分别写入不同内容。在浏览器和 iOS 检查目录、文件预览、`#` 引用、Git 分支与终端实际命中的机器。在浏览器核对文件评论和分享按环境隔离。改绑 Agent 后分别打开旧任务和新任务，并检查同一创建请求重试仍归到原任务。
- [ ] **运维人员可以新增并重启执行机（FR-3 至 FR-5）。** 从发布制品在 macOS 和 Linux 安装，浏览器生成配对码。验证过期码、重复使用、重启未登录时上线、HTTPS 301 换端口重连、撤销后失去授权，以及同一轮对话掉线重连只执行一次。核对浏览器和 iOS 环境状态及 Provider 信息。
- [ ] **远端用户可以使用项目附件和受控终端（FR-3、FR-6）。** 从 Web、iOS 和 IM 上传附件，确认所选 Provider 能读取，历史预览可访问同一份上传内容。检查编辑冲突、权限撤销、远端终端退出、文件分享和环境离线的行为。
- [ ] **调度者可以确认执行目标（FR-7、FR-8）。** 在浏览器和 iOS 查看 Graph 运行的环境，验证同环境 Prompt、Shell、Hook 访问同一目录，异环境节点在启动前指出冲突。改绑定时器使用的 Agent 后核对「待确认」，已有运行可按保存的环境续跑。
