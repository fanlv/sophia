# Sophia

<p align="center">
  <strong>本地优先的 AI 提供商工作台，覆盖对话、可视化工作流与定时自动化。</strong>
</p>

<p align="center">
  <a href="./README.md">English</a> | 简体中文
</p>

Sophia 把本机和已配对机器上的 AI 编程工具接入同一套 Web 与 iOS 工作台。通过
[Agent Client Protocol（ACP）](https://agentclientprotocol.com/)统一运行对话和可复用的多 AI 提供商工作流，
实时展示执行过程，并将任务历史保存在 Sophia 后端。

Sophia 面向在个人电脑或其他受控环境中运行的可信共享实例。多个登录账号共享同一套 Agent 和
业务数据，并通过角色限制可用能力。项目目前仍在快速开发中，在稳定版本发布前，API 和本地
数据格式可能会发生变化。

## 核心功能

- **统一接入多个 AI 提供商**：维护内置与自定义 ACP AI 提供商目录，探测可用模型和思考等级，并支持在
  对话中切换 AI 提供商、模型和思考等级。
- **按环境管理 AI 提供商**：在 Web 或 iOS 查看所选环境的可用工具、版本与用量，运行受支持的安装、
  升级和卸载流程，并管理登录、环境变量与代理。部分提供商支持导入登录文件和跨环境登录同步。
- **实时 AI 提供商对话**：首页支持向一个或多个 Agent 发消息。回答、思考、工具调用和完整错误实时展示。
  支持任务置顶、会话收藏、只读分享和历史分页。普通任务运行期间发送的后续消息由服务端持久排队，Web 与 iOS 共用。
- **安静的完成通知**：Graph 结束和对话轮次可以共用 Shell Hook 通知外部系统；当 Web 或 iOS
  页面正在实时查看该 Job 时，对话通知默认跳过。
- **Agent 与执行环境**：为每个 Agent 设置执行环境、默认工作目录和 AI 配置。可在本机或已配对的
  macOS/Linux 机器上运行，按环境浏览文件、使用终端和查看资源。普通对话可在发送消息时切换执行位置。
- **可视化 Graph 工作流**：通过画布连接 Prompt、Clarify、Shell、If/Else 和 Loop 节点，
  支持变量、并发控制、静态校验、Hook、实时进度以及可恢复的人工确认步骤。
- **定时自动化**：一次性或按 Cron 运行 Prompt 和 Graph 工作流，支持启停、超时、并发上限、立即运行和执行历史。
- **阅读器与推送**：Web 阅读器浏览授权目录中的 Markdown，支持大纲、Mermaid、批注、收藏和分享。
  Web 与 iOS 都可以查看已归档的推送全文，iOS 支持自托管 APNs 任务提醒。
- **Web 界面外观**：在「设置 → UI 设置」调整界面主题和字体。
- **本地持久化与统计**：将 Agent、任务、会话、工作流、定时任务和用量统计保存为本地文件。
  可按 Agent、模型、工具和时间范围查看使用情况，并提供每日 Token 明细与模型提供方上报的
  缓存命中率。
- **即时通讯接入**：在设置中完成配置后，可通过飞书/Lark 和个人微信接收任务并回复结果。
- **原生 iOS 客户端**：`ios/` 下的 SwiftUI 应用 Sophia 通过可达的服务地址连接同一个后端，支持对话、
  附件、Graph 运行、定时任务和用量统计。
- **CLI 与项目 Skill**：通过 `sophia-cli` 管理 Job、工作流、定时器和通知，或使用 OpenSSH 连接
  已配对的远端执行环境。

## 界面预览

### 首页与 Agent

![Sophia 首页中的任务列表](./docs/images/home.png)

### AI 提供商对话

![Sophia AI 提供商对话与实时工具调用](./docs/images/chat.png)

### 可视化工作流

![Sophia 可视化 Graph 工作流编辑器](./docs/images/workflow.png)

### 用量统计

![Sophia 用量统计](./docs/images/usegae.png)

### 设置

![Sophia 设置](./docs/images/setttings.png)

### iOS 客户端（Sophia）

| 最近任务 | 新任务 |
|---|---|
| ![Sophia 最近任务列表](./docs/images/ios-recent-tasks.jpg) | ![Sophia 新任务面板](./docs/images/ios-new-task-composer.png) |

| AI 提供商对话 | 定时任务 |
|---|---|
| ![Sophia AI 提供商对话与实时工具调用](./docs/images/ios-ai-provider-conversation.png) | ![Sophia 定时任务列表](./docs/images/ios-scheduled-tasks.jpg) |

| 文件浏览 | 设置 |
|---|---|
| ![Sophia 项目文件浏览](./docs/images/ios-files.jpg) | ![Sophia 设置](./docs/images/ios-settings.png) |

| 用量统计 | 每日 Token 明细 |
|---|---|
| ![Sophia 用量统计](./docs/images/ios-usage-statistics.png) | ![Sophia 每日 Token 明细](./docs/images/ios-usage-daily-token.png) |

## Graph Workflow

Graph Workflow 将可重复的工作编排成可视化流程，统一保存在工作流库中。手动启动时，按连线顺序
取第一个新建会话的 Prompt 节点。该节点必须配置 Agent，由它提供任务归属、执行环境和默认工作目录。
工作流可预设该 Agent 目录下的工作目录。同一次 Graph 运行固定在一个环境，开新会话的其他节点也应选择绑定到该环境的 Agent。

### 编排多 AI 提供商流程

- **Prompt 节点**可用节点设置或所选 Agent 的默认 AI 提供商、模型和思考等级新建会话，也可继承上游会话的上下文。
- **Clarify 节点**会主动暂停工作流，等待人工讨论。你可以在该节点的会话中继续沟通，得出
  结论后再恢复后续流程。
- **Shell 节点**在 AI 提供商任务之间运行项目命令，因此可以把分析与构建、测试、Lint、脚本
  或部署步骤串在一起。
- **If/Else 节点**根据变量条件选择分支；**Loop 节点**可以按固定次数执行嵌套子图，也可以
  一直运行到满足指定条件。
- 流程可以分叉并发执行，再在下游汇合。工作流级配置可限制并发数、节点与任务超时、循环次数
  和运行时生成的节点实例总量。

节点之间通过变量传递结构化结果。Prompt 和 Shell 节点可以输出命名变量，供后续 Prompt、
条件判断和脚本使用。保存或运行前，Sophia 会一次性校验拓扑、条件表达式、变量引用、并行
写入冲突以及并发复用同一会话等问题，并完整展示所有校验错误。

### 观察、控制与恢复运行

- 画布实时展示节点和连线状态；每个 AI 提供商节点的对话、思考、工具调用、命令输出、耗时和
  完整错误信息都可以在运行记录中查看。
- 可以立即停止整个流程，也可以请求在当前步骤边界停止；尚未生效的分步停止还可以取消。
- 失败、超时、中断和分步停止的流程都会保留可恢复状态。继续运行时会保留已经完成的工作，
  只重试未完成部分，包括嵌套循环中正在执行的轮次。
- 正在运行或可恢复的流程可以应用新版本。尚未开始的节点使用新配置，运行中和已完成的节点
  仍保留它们实际执行时的版本。
- 节点 Hook 和结束 Hook 可用于发送通知、记录外部状态或触发后续脚本，并且不会改变工作流
  本身的执行结果。

Graph Workflow 适合多 AI 提供商代码审查、规划/实现/验证流水线、带人工审批的调研任务、重复
批处理，以及其他比单轮对话更需要控制力和可观察性的任务。

### Code Review 示例

[`docs/demo/review-demo.json`](./docs/demo/review-demo.json) 提供了一个可复用的多 AI 提供商
代码审查工作流。流程会在两个主审 AI 提供商之间轮换，要求当前 AI 提供商逐项复核审查结果，可选
调用另一个 AI 提供商进行对抗验证，再复用原会话修复确认的问题。外层与内层循环会重复执行审查、
验证和修复，直到结果逐步收敛。

该示例是可移植的 Graph 配置。运行前为新建会话的节点配置 Agent，按需设置 `Code`、`Doc`、
`MultiWorker`、`AIProviderCheck` 和 `Notice` 变量。以下命令可校验配置并添加到 CLI 管理的工作流库。

```bash
sophia-cli workflow validate --config-file docs/demo/review-demo.json
sophia-cli workflow create --name "Code Review" \
  --description "多 AI 提供商迭代审查、验证与修复" \
  --config-file docs/demo/review-demo.json
```

## 定时任务

从 Web 的「定时任务管理」或 iOS 的「定时任务」入口安排一段 Prompt 或已保存的图工作流。
可指定日期和时间执行一次，也可按每小时、每天、每周或自定义五段 Cron 重复执行。重复计划
可在指定日期结束，也可限制累计受理次数。

后端按定时器的时区触发，并限制同一定时器的并发数。可停用计划，也可用「立即运行」消耗
一次执行机会。启用需要相应执行权限，工作流更新后需要确认新版本。

Prompt 定时器保存所选 Agent 的执行环境、工作目录和 AI 配置。Graph 定时器执行已确认的工作流版本，
使用运行目标绑定的环境，并在每次启动时刷新各节点所选 Agent 的默认 AI 提供商、模型与思考等级。

执行记录包含状态、错过的触发和完整错误，也可打开关联的 Job。删除定时器后，仍可查阅既有执行记录。
也可通过 `sophia-cli schedule` 管理计划和查看历史。

自动触发需要后端运行，远端执行还需要对应 daemon 在线。可用 `make web-watch` 在端口空闲时自动拉起后端。

## 完成 Hook

可以在设置中配置一段全局默认 Shell Hook，用于任务完成通知或其他副作用。Graph 终点结点可选择
使用它；每个交互式对话轮次在完成、失败或停止后也会判断是否执行。默认情况下，如果有已登录的
Web 或 iOS 页面正在可见地查看该 Job，对话 Hook 会被跳过。隐藏的浏览器标签页、非活跃的 iOS App、
公共分享读者和内部订阅者排除在查看者统计之外。队列中仍有待发消息时也会跳过对话 Hook。

脚本可读取触发来源、Job/Session 标识、本轮结果、错误信息、最后一条助手消息和查看状态等
`SOPHIA_*` 上下文变量。脚本在当前轮次或 Graph 运行的执行环境和工作目录中执行。
本机临时脚本放在 `$LOCAL_MEMORY/var/sophia/tmp/shell/`，必要时使用系统临时目录。远端临时脚本放在
daemon 状态目录下的 `shell/`。Hook 输出用于诊断，任务结果独立记录。

## 阅读器

从 Web 侧边栏打开 **Reader**，也可访问同一站点的 `/reader/`。在「文件」中选择已授权的执行环境，
添加目录到文库，打开 Markdown 查看正文、大纲、Mermaid 图表、原文和批注。有分享权限时可生成或撤销只读链接。

「推送消息」显示当前账号的归档，默认筛选未读，可切换到已读或全部。通过 APNs 发送的完整正文也可在
iOS 的「设置 → 通知与集成 → 推送消息」中阅读。 [iOS 推送配置](ios/README.md#配置任务推送)

## iOS 客户端

[`ios/`](./ios) 目录是原生 SwiftUI 客户端 **Sophia**。它通过与 Web 共用的 HTTP 和 SSE 接口访问后端，
共享同一套 Agent、任务和会话，AI 提供商在选定的执行环境中运行。

- **连接与登录**：保存多个 Sophia 地址并一次连接一个实例。健康检查、Cookie 会话和可选的两步验证
  与 Web 共用。明文 `http://` 地址需要显式确认，操作入口按权限显示。
- **任务和收藏**：任务列表分页加载，支持按 Agent 筛选、隐藏定时运行，以及置顶、重命名、删除和停止。
  收藏的会话跟随登录账号，与 Web 同步。后端不可达时可查看标为过期的本地缓存。
- **AI 提供商对话**：新建对话时选择 Agent、AI 提供商、模型和思考等级，也可以继续已有
  对话。回答、思考过程、工具调用、图片、Markdown、表格和可单独复制的代码块通过 SSE 实时
  展示。回复显示耗时及可用的 Token 用量，任务页顶部显示工作目录和 Git 分支。AI 提供商忙碌时发送的消息
  会保留在服务端队列中，App 重启后仍可恢复，并与 Web 端同步。
- **文件和终端**：发送照片、相机拍摄和系统文件，或从其他应用导入附件。在授权环境打开文件浏览器和终端，
  支持文件预览、下载及文本编辑。
- **预置消息与历史**：所有 Agent 共用设置中的「预置消息」列表，对话也可以复用最近发送过的内容。
- **Graph Workflow**：启动全局库中的工作流前，可以调整全局执行限制、初始变量，
  以及 Prompt、Shell、澄清和条件节点的逐节点配置。运行页展示进度、执行轨迹、节点会话和
  Shell 输出，并支持停止、步骤后停止、取消停止、恢复运行和结束澄清讨论。
- **定时任务**：管理 Prompt 和图工作流定时器，可立即运行、筛选执行记录并打开关联的 Job。
- **用量统计**：支持 7/30/90 天、全部和自定义范围，展示耗时、轮次、每日 Token 明细、模型
  提供方上报的缓存命中率，以及按 Agent、模型和工具的排行。
- **AI 提供商与推送阅读**：按执行环境管理工具、登录和环境变量。查看归档正文时可调整阅读主题和字体。
- **连接管理**：查看当前服务地址和最后成功同步时间，重启 Web 服务、重新配置连接，或退出并
  清除连接。
- **后台行为**：应用离开活跃前台状态后停止事件流，回到前台重新读取服务端快照，不会静默展示
  过期进度。

接口错误会保留请求方法、URL、HTTP 状态和完整响应正文，并支持在应用内复制。

构建需要 macOS、Xcode 26 或更新版本、iOS 26 或更新版本，以及 CocoaPods 1.15 或更新版本：

```bash
make pod-install   # 安装或同步 iOS CocoaPods 依赖与 workspace
make build-ios     # 构建真机 Debug 版本
make test-ios      # 无签名构建 iOS Simulator 版本
make e2e-ios       # 在模拟器运行原生 XCUITest 端到端测试
```

请打开 `ios/Sophia.xcworkspace`，不要直接打开 `ios/Sophia.xcodeproj`；选择签名团队后即可
运行。更详细的能力范围和验证边界见 [`ios/README.md`](./ios/README.md)。

## AI 提供商支持

Sophia 的内置目录目前支持以下 ACP CLI。「AI 提供商」页面可对目录中声明了对应能力的条目执行
安装、升级、卸载和可用性检查，也可以在同一目录中添加自定义 ACP 启动定义。工具装在要运行它的执行环境上。

| AI 提供商 | 必需的 CLI | Sophia 使用的 ACP 命令 | ACP 接入方式 |
|---|---|---|---|
| TraeCLI | `traex` | `traex acp serve` | CLI 内置 |
| Grok | `grok` | `grok --no-auto-update agent stdio` | CLI 内置 |
| OpenClaw | `openclaw` | `openclaw acp` | CLI 内置 |
| Claude Code | `claude` | `claude-agent-acp` | **需要额外安装 `@agentclientprotocol/claude-agent-acp` 包** |
| Antigravity | `agy` | `antigravity-acp` | 自动安装所需的 `antigravity-acp` 包和 Bun |
| Cursor | `cursor-agent` | `cursor-agent acp` | CLI 内置 |
| GitHub Copilot | `copilot` | `copilot --acp --stdio` | CLI 内置 |
| Droid | `droid` | `droid exec --output-format acp` | CLI 内置 |
| Kimi | `kimi` | `kimi acp` | CLI 内置 |
| Codex | `codex` | `codex-acp` | **需要额外安装 `@agentclientprotocol/codex-acp` 包** |
| CodeBuddy | `codebuddy` | `codebuddy --acp` | CLI 内置 |
| Kiro | `kiro-cli` | `kiro-cli acp` | CLI 内置 |
| OpenCode | `opencode` | `opencode acp` | CLI 内置 |
| KiloCode | `kilocode` | `kilocode acp` | 可通过 AI 提供商目录使用 npm 安装 |
| QCode | `qoderclicn` | `qoderclicn --acp` | CLI 内置 |
| Gemini | `gemini` | `gemini --acp` | 可通过 AI 提供商目录使用 npm 安装 |
| Devin | `devin` | `devin acp --process-model in-process` | 可通过 AI 提供商目录中的脚本安装 |
| DeepSeek Harness | `dsh` | `dsh --profile acp` | 可通过 AI 提供商目录使用 npm 安装 |

账号和订阅由对应服务商管理。Sophia 提供目录已接入的登录方式，并支持相应工具的登录文件导入和环境间同步。

只要有一个可用 AI 提供商就能开始对话。某个 AI 提供商不可用或探测失败时，Sophia 会跳过它，
不会阻塞应用其余部分的加载。

## 快速开始

### 环境要求

- Go `1.25` 或更高版本
- 前端使用 Node.js `26.15.1` LTS 和随附的 npm `11.21.3`。使用 nvm 时，在 `web/` 运行 `nvm install` 和 `nvm use`，再从同一个 shell 回到仓库根目录执行 Make 命令。 [Node 版本](web/.nvmrc) · [包管理器](web/package.json)
- Git、GNU Make、Bash，以及 `lsof` 等常用 Unix 工具
- 至少一个受支持 ACP AI 提供商的可用账号；对应 CLI 可在启动前安装，也可以稍后从
  **设置 > AI 提供商**安装

当前构建和服务脚本主要面向 Linux 与其他类 Unix 环境。

### 1. 克隆仓库并配置本地存储

```bash
git clone https://github.com/fanlv/sophia.git
cd sophia

export LOCAL_MEMORY="$HOME/.sophia-memory"
mkdir -p "$LOCAL_MEMORY"
```

`LOCAL_MEMORY` 必须是绝对路径。Sophia 会以它作为持久化配置、任务、会话、工作流、
定时任务、上传文件和用量统计的根目录。

### 2. 构建并启动 Sophia

```bash
make web
```

在普通源码检出中，Sophia 由一个后端进程同时提供构建后的前端页面和 API，默认地址为：

```text
http://127.0.0.1:8090
```

`make web` 会构建前端和后端，以脱离终端的方式启动后端，并将日志写入
`/tmp/quartet-backend.log`。

### 3. 打开页面

首次打开时先创建管理员账号，后续访问需要登录 Sophia。创建或选择 Agent，选择可用的 AI 提供商
和模型，然后发送消息。AI 提供商安装、环境变量和角色分工统一在
**设置 > AI 提供商**中维护。

## 执行环境

Sophia 默认提供 `local` 环境，即后端进程所在的机器。可配对 macOS 或 Linux（arm64、amd64）以增加远端环境，
由目标机上的 `sophia-daemon-cli` 主动连接 Sophia 的 HTTPS 入口。

1. 管理员在「设置 → 执行环境 → 添加环境」填写目标名称和对目标机器可达的 Sophia HTTPS 地址，生成一次性配对码。
2. 在目标机器上，以实际执行任务的系统账号运行界面生成的安装命令。它会安装发行版、完成配对并启动后台服务。
3. 环境在线后，在详情中配置授权根目录和用户授权，在 Agent 设置中选择环境、工作目录和默认 AI 提供商。
   工作目录可用绝对路径，也可用 `$HOME/projects` 或 `${PROJECT_ROOT}/repo` 等模板。变量在实际执行的机器上展开，结果必须是绝对路径。

远端执行使用内置目录中支持的 AI 提供商。

普通对话的输入栏可以为下一条消息选择环境和工作目录。切换位置时，在同一个 Job 下开启新的 AI 会话并交接上下文，
历史保留在原会话。文件、终端、AI 提供商与系统资源视图都可按环境访问。「项目约定」保存可从文件面板选择的
`AGENTS.md` / `AGENTS.local.md` 所在目录。

远端可用 `sophia-daemon-cli service status` 和 `sophia-daemon-cli service logs` 检查服务。
发行版会检查更新并在空闲时切换，也可手动执行 `sophia-daemon-cli update`。
用 `sophia-daemon-cli service install --boot` 可配置无人登录时启动，完整卸载用 `sophia-daemon-cli uninstall`。
有终端权限的用户也可从命令行连接远端。 [SSH 用法](#连接远端环境-ssh)

## 外部 ACP AI 提供商

最直接的方式是使用**设置 > AI 提供商 > 安装与升级**。执行前会展示目录中预置的完整命令，
执行后会保留完整结果。也可以使用外部 AI 提供商的官方工具手工安装和登录。此时需要确保 AI 提供商
CLI 和 ACP 适配器可被实际执行任务的后端或 daemon 找到。修改服务的 `PATH` 后重启对应进程。

Claude Code 和 Codex 的主 CLI 包本身不提供 Sophia 使用的 ACP 命令。安装 `claude` 或
`codex` CLI 后，还需要分别安装对应的 ACP 适配器：

```bash
npm install -g @agentclientprotocol/claude-agent-acp
npm install -g @agentclientprotocol/codex-acp
```

Claude Code 要求执行环境中同时能找到 `claude` 和 `claude-agent-acp`，Codex 要求
同时能找到 `codex` 和 `codex-acp`。

## 服务命令

| 命令 | 说明 |
|---|---|
| `make build` | 构建 CLI、后端和前端产物 |
| `make web` | 构建前端和后端，并启动或重启脱离终端运行的 Web 服务 |
| `make web-status` | 查看后端与 watchdog 状态 |
| `make web-logs` | 持续查看 `/tmp/quartet-backend.log` |
| `make web-stop` | 停止 watchdog、后端并清理游离的 `sophia-web` 进程 |
| `make backend-stop` | 只停止后端，保留 watchdog |
| `make web-watch` | 启动独立 watchdog，在端口不可用时拉起后端 |
| `make web-watch-stop` | 只停止 watchdog，不停止后端 |
| `make web-watch-logs` | 持续查看 `/tmp/quartet-watchdog.log` |
| `make build-frontend` | 将 SPA 重新构建到 `static/`，不重启后端 |
| `make build-web` | 构建 `bin/sophia-web`，不重启服务 |
| `make build-cli` | 构建 `bin/sophia-cli` |
| `make install-project-tools` | 安装 `sophia-cli` 与全部项目 Skill |
| `make test-go` | 运行全部 Go 测试 |
| `make test-web` | 运行前端组件测试 |
| `make lint-web` | 运行前端 ESLint 检查 |
| `make e2e` | 运行前端 Playwright 测试 |
| `make build-ios` | 在 macOS/Xcode 上构建 iOS 应用 |
| `make test-ios` | 无签名构建 iOS Simulator 目标 |
| `make pod-install` | 安装或同步 iOS CocoaPods 依赖 |
| `make e2e-ios` | 在模拟器运行原生 iOS UI 测试 |

## 配置

| 环境变量 | 必需 | 说明 |
|---|---:|---|
| `LOCAL_MEMORY` | 是 | Sophia 持久化数据和运行状态使用的绝对路径 |
| `SOPHIA_LISTEN_ADDR` | 否 | 覆盖默认监听地址 |
| `SOPHIA_CORS_ORIGINS` | 否 | 以逗号分隔的跨域来源白名单；未设置时仅允许同源 |
| `SOPHIA_TRUSTED_PROXIES` | 否 | 可信反向代理的 IP/CIDR，用于识别客户端 IP 和 HTTPS。默认只信任回环地址，设为 `none` 可禁用 |
| `SOPHIA_LOG_LEVEL` | 否 | 初始日志级别：`debug`、`info`、`warn` 或 `error` |
| `SOPHIA_LOG_HTTP_BODY` | 否 | 记录 HTTP 请求和响应正文；默认关闭，可能暴露密钥 |
| `SOPHIA_STATIC_DIR` | 否 | 构建后的前端目录，默认为 `static` |
| `SOPHIA_CERTS_DIR` | 否 | 存放 `cert.pem` 和 `key.pem` 的目录，默认为 `$LOCAL_MEMORY/sophia/certs/` |
| `SOPHIA_ENABLE_HTTPS` | 否 | 设为 `1`、`true` 或 `yes`，且证书和私钥齐备时启用 HTTPS |
| `SOPHIA_MAX_ACP_AI_PROVIDERS` | 否 | ACP AI 提供商实例缓存上限 |
| `SOPHIA_ACP_PROBE_CONCURRENCY` | 否 | 每个后端同时运行的 ACP 临时探测数，默认 1。启动、列表刷新、验证和预览共用额度，正常聊天不占用 |
| `SOPHIA_PATH_ONLY` | 否 | 设为 `1` 时仅从 `PATH` 查找 CLI，跳过用户安装目录的兜底查找 |
| `SOPHIA_MESSAGES_CACHE_BYTES` | 否 | 消息历史内存缓存预算；设为 `0` 可关闭 |
| `SOPHIA_BASE_URL` | 否 | `sophia-cli` 使用的后端地址，默认先探测本机 HTTPS 443，再尝试 HTTP 8090 |
| `SOPHIA_DAEMON_SSH_PORT` | 否 | 远端 daemon 连接本机 `127.0.0.1` 的 SSH 端口，默认 22。设为 0 关闭中继 |

登录结果、已认证会话的来源和写请求结果按 UTC 日期追加到 `$LOCAL_MEMORY/var/sophia/state/auth/audit/`。旧安装使用 `var/quartet` 下的对应目录。审计记录使用独立的会话编号。

已有安装继续使用 `$LOCAL_MEMORY/quartet/` 和 `$LOCAL_MEMORY/var/quartet/` 中的数据。新安装使用
`sophia/` 和 `var/sophia/`。同一设置优先使用 `SOPHIA_*`，也接受旧的 `QUARTET_*`。
安装项目工具时也会提供 `quartet-cli`，供现有脚本继续调用。

`make web` 默认通过 HTTP 监听 `0.0.0.0:8090`。证书目录中同时存在 `cert.pem` 和
`key.pem` 时，运行 `SOPHIA_ENABLE_HTTPS=1 make web` 可启动单个 HTTPS 监听，默认地址为
`0.0.0.0:443`。缺少任一文件时使用 HTTP。HTTPS 证书加载失败时，启动会报错退出。

`SOPHIA_LISTEN_ADDR` 可以覆盖任一协议的监听地址。运行 `make web-status`、`make web-stop`
和 `make web-watch` 时使用相同的 HTTPS 与证书设置。macOS 上的 `make autostart-install`
会保存这些设置，用于之后的自启。

CLI 默认探测 `https://127.0.0.1:443` 上的 Sophia 后端，不可用时尝试 `http://127.0.0.1:8090`。
自动探测到的本机 HTTPS 连接跳过证书校验，显式设置的 HTTPS 地址使用正常证书校验。CLI 按实际后端地址保存会话。

Sophia 使用 Cookie 会话保护用户私有 API。首次启动时，在 Web 初始化页创建首个管理员。后续由管理员在设置中创建用户和分配角色。Web、iOS 和 `sophia-cli` 均通过 Cookie 登录，远端 daemon 使用独立的配对凭据。 [权限与访问控制](docs/arch/permissions/README.md)

在 Web 或 iOS 的「设置 → 账号安全」可为当前账号开启两步验证。开启后，每次登录都需验证密码和 6 位动态码，其他已有会话会退出。请离线保存首次展示的恢复码。若验证器和恢复码都丢失，在部署机上使用后端的同一 `LOCAL_MEMORY` 运行 `sophia-cli auth recover --username <账号>`，然后在 Web 或 iOS 登录时用生成的恢复码重新绑定。

## 数据与隐私

Sophia 后端将实例数据保存在本地文件中。

```text
$LOCAL_MEMORY/
├── sophia/
│   ├── config/       # 认证、Agent、Prompt、工作流、定时任务和预置消息
│   ├── data/         # 设置、AI 提供商目录、任务、上传、阅读器、IM 与分享数据
│   └── usage-stats/  # 按月分片的用量统计
└── var/sophia/
    ├── state/        # Agent 目录绑定、会话状态、定时任务历史与推送归档
    ├── secrets/      # 部署使用的私钥等本地凭据
    ├── cache/        # 可重建缓存
    └── tmp/          # 进程临时文件；Hook 脚本位于 tmp/shell/
```

重要记录采用原子写入。`LOCAL_MEMORY` 覆盖 Sophia 后端数据。本机或远端的项目目录、外部 AI CLI 凭据、
以及 daemon 在目标机上的配对状态均由所在机器保存。登录账号共享 Agent 和任务等实例数据，角色
和环境授权控制可用操作。会话收藏、阅读器文库与推送归档按登录账号保存。

消息和文件仍会发送给你选择的 AI 提供商与模型提供方。请查看对应提供方的隐私政策，并了解其
本地 CLI 获得的权限。

## 架构

```mermaid
flowchart LR
    UI["React + Vite 工作台与阅读器"]
    IOS["SwiftUI iOS 客户端"]
    CLI["sophia-cli + 项目 Skill"]
    API["Go + Hertz 后端"]
    ACP["本机 ACP 子进程"]
    DAEMON["远端 sophia-daemon-cli"]
    REMOTE["远端 ACP、Shell 与文件"]
    DATA["本地文件存储"]
    IM["飞书 / Lark 与微信"]

    UI <-->|HTTP + SSE| API
    IOS <-->|HTTP + SSE| API
    CLI <-->|认证 HTTP| API
    API <-->|ACP stdio| ACP
    DAEMON -->|连接与执行流| API
    DAEMON <-->|在目标机执行| REMOTE
    API <-->|原子读写| DATA
    IM <-->|消息与媒体| API
```

HTTP handler 只负责参数校验、鉴权与服务编排，业务规则由 service 维护，repository 负责
持久化，`backend/types/path` 统一管理存储布局。所有 AI 提供商都通过同一套 ACP 会话与事件
链路接入。根目录的 `go.mod` 管理后端、两个 CLI 和 iOS Go 契约测试。

| 路径 | 作用 |
|---|---|
| `backend/cmd/web` | Web 服务、API 路由、中间件和应用装配 |
| `backend/services` | 认证、AI 提供商、任务、Graph、调度、Agent、执行环境、阅读器与其他业务逻辑 |
| `backend/repository` | 本地数据持久化 |
| `backend/pkg` | ACP、即时通讯、文件存储、日志和通用基础设施 |
| `backend/types/model` | 共享请求、响应与领域模型 |
| `backend/types/path` | 配置、业务数据和运行状态的统一路径规则 |
| `cmd/sophia-cli` | 管理工作流、定时任务、Agent、Job、AI 提供商与微信，以及连接远端环境 SSH |
| `cmd/sophia-daemon-cli` | 配对、运行及管理远端 daemon |
| `web` | React 工作台与独立阅读器入口 |
| `ios` | 原生 SwiftUI 客户端（Sophia） |
| `skill` | 由 `sophia-cli` 驱动的项目 Skill |

## CLI 与项目 Skill

为受支持的 AI 编程工具安装 `sophia-cli` 和项目自带的 Skill。

```bash
make install-project-tools
```

该命令会将 `sophia-cli` 默认安装到 `~/.local/bin`，并注册：

- `sophia-workflow` 支持创建、查看、校验、更新、删除和运行 CLI 管理的工作流。用户
  手工编排的工作流对 CLI 保持只读。
- `sophia-schedule`：管理 Prompt 和图工作流定时器，并查询执行历史。
- `sophia-notify` 用于推送通知和运行结果，默认发 APNs，用户指定微信时通过 iLink 发送。
- `sophia-job` 用于新建和继续对话、等待指定轮次、读取 Session 历史，以及管理 Job 和队列。
- `sophia-ssh` 用于登录 Sophia 的远端执行环境和运行 SSH 命令。

CLI 还可以列出 Agent 和已安装的 AI 提供商。只安装一套项目 Skill 时，显式指定其名称。

```bash
make install-skill SKILL_NAME=sophia-workflow
```

同一命令也接受 `sophia-schedule`、`sophia-notify`、`sophia-job` 和 `sophia-ssh`。

### 连接远端环境 SSH

```sh
sophia-cli auth login
sophia-cli ssh environments --json
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>'
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>' --batch -- 'pwd'
```

使用已获终端授权且在线的配对环境。远端需运行支持 SSH 中继的 daemon 和 SSH 服务，macOS 可通过「远程登录」开启 SSH。主端 CLI 通过 OpenSSH 的 `ProxyCommand` 与远端 SSH 服务连接，按环境 ID 校验主机密钥。连接选项随命令传入，使用 `--identity` 可指定密钥，使用 `--ssh-config` 可指定要读取的 OpenSSH 配置文件。

## 开发

```bash
make build           # 构建全部应用产物
make build-all       # 构建所有 Go 应用
make build-cli       # 构建 sophia-cli
make build-frontend  # 类型检查并构建 React 应用
make test-go          # 运行全部 Go 测试
make test-ios        # 在 macOS 上无签名构建 iOS Simulator 目标
make e2e-ios         # 在模拟器运行原生 iOS UI 测试
make test-web        # 运行前端组件测试
make lint-web        # 运行前端 ESLint 检查
make e2e             # 运行 Playwright 端到端测试
make test            # 运行 Go 测试、前端测试和端到端测试
go test ./...        # 运行 Go 测试
```

在 macOS 上，同一用户的 Sophia 工作目录共用一把构建锁。通过 Make 启动的 Go 构建与测试、前端构建、Vitest、Playwright 和 Xcode 任务排队执行。直接调用底层工具会绕过这把锁。Vitest 默认最多运行 2 个 worker。

Playwright 默认使用隔离的临时目录和模拟 ACP，单 worker 运行。可用 `QUARTET_E2E_WORKERS` 调整并发。`QUARTET_E2E_REAL_PROVIDERS=1 make e2e` 会使用本机 CLI 和凭据并强制单 worker，可能产生真实模型请求和费用。

可以在 `web/` 目录中使用前端命令

```bash
npm run dev
npm run build
npm run lint
npm test
```

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交修改前，请遵循现有的服务分层，并运行与所改代码相关的
检查。

## 开源协议

Sophia 使用 [Apache License 2.0](LICENSE) 开源。
