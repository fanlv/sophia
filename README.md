# Sophia

<p align="center">
  <strong>A self-hosted workbench for AI coding tools, conversations, and automation.</strong>
</p>

<p align="center">
  English | <a href="./README.zh-CN.md">简体中文</a>
</p>

Sophia brings the AI coding tools on your computer and paired machines into one
Web and iOS workbench. It connects to AI Providers through the
[Agent Client Protocol (ACP)](https://agentclientprotocol.com/), streams their
activity, and keeps conversations and workflow history on your Sophia server.

Sophia runs on a personal computer or another trusted host. Roles control access
to instance features, and each account has its own conversations. The project is
under active development, and APIs and local data formats may change.

## Highlights

- **Group chat and conversations.** Message the default Agent or use `@` to
  address one or more Agents. Follow answers and tool calls live, resume a
  previous session, pin jobs, save favorites across devices, and share read-only
  links. Follow-up messages can queue on the server while a turn runs.
- **AI Providers and model choices.** Choose the provider, model, and reasoning
  level in the composer. Manage supported tools, sign-in, usage, environment
  variables, and proxies by execution environment. Supported providers can
  import login files and synchronize credentials across environments.
- **Agents and execution environments.** Give each Agent a default machine,
  working directory, and AI configuration. Switch machines or directories for
  the next message, browse files, check system resources, or connect to a
  paired macOS or Linux host through the terminal or SSH relay.
- **Visual workflows.** Build graphs in the Web editor with Prompt, Shell,
  If/Else, Loop, and Clarify nodes. Pass variables between nodes, control
  concurrency, inspect live progress and output, and resume after a failure
  or a human review.
- **Scheduled automation.** Run Prompts and Graph Workflows once or on a Cron
  schedule. Trigger them manually, configure timeouts and concurrency limits,
  and open the resulting jobs from execution history.
- **Native iOS client.** Use the same Agents and conversations from an iPhone.
  Open tasks, favorites, files, and terminal in bottom panels. Attach files and
  photos, mark up images, follow workflow runs, and receive self-hosted APNs
  task alerts.
- **Reader and notifications.** Read Markdown from authorized local or paired
  environments in the Web Reader, with outlines, Mermaid diagrams, comments,
  and sharing. Read the push archive on Web and iOS. Connect Feishu/Lark or
  personal WeChat for messaging, or call an external system from a Shell
  completion hook.
- **Usage and settings.** Review tokens, turns, elapsed time, tool calls, and
  cache hit rates by time range. Configure account roles and two-step
  verification, and choose a Web theme and interface font.
- **CLI and project skills.** Use `sophia-cli` to manage jobs, workflows,
  schedules, notifications, and settings, or open an SSH session to a paired host.

## Screenshots

Captured from the Web app and the iPhone simulator with sample data.

### Web

| Group chat | Conversation and model choices |
| --- | --- |
| <img src="./docs/images/readme/web-home.png" width="480" alt="Sophia Web group chat with two Agents"> | <img src="./docs/images/readme/web-conversation.png" width="480" alt="Sophia Web conversation and model configuration"> |

| Visual workflow editor | Markdown Reader |
| --- | --- |
| <img src="./docs/images/readme/web-workflow.png" width="480" alt="A release workflow with parallel checks and human review in the Sophia graph editor"> | <img src="./docs/images/readme/web-reader.png" width="480" alt="Sophia Reader displaying a Markdown guide, a Mermaid diagram, and its outline"> |

| Usage statistics | Settings |
| --- | --- |
| <img src="./docs/images/readme/web-statistics.png" width="480" alt="Sophia Web daily token usage and model breakdown"> | <img src="./docs/images/readme/web-settings.png" width="480" alt="Sophia Web theme and interface font settings"> |

### iOS

| Group chat | Task list | Conversation | Model configuration |
| --- | --- | --- | --- |
| <img src="./docs/images/readme/ios-home.png" width="200" alt="Sophia iOS group chat"> | <img src="./docs/images/readme/ios-tasks.png" width="200" alt="Sophia iOS task list in a bottom panel"> | <img src="./docs/images/readme/ios-conversation.png" width="200" alt="Sophia iOS conversation and reply"> | <img src="./docs/images/readme/ios-model-picker.png" width="200" alt="Sophia iOS model configuration panel"> |

| Workflow run | Scheduled tasks | Usage statistics | Settings |
| --- | --- | --- | --- |
| <img src="./docs/images/readme/ios-graph.png" width="200" alt="Sophia iOS workflow run waiting for human review"> | <img src="./docs/images/readme/ios-schedules.png" width="200" alt="Sophia iOS scheduled tasks"> | <img src="./docs/images/readme/ios-statistics.png" width="200" alt="Sophia iOS daily token usage"> | <img src="./docs/images/readme/ios-settings.png" width="200" alt="Sophia iOS settings"> |

## Graph Workflows

Graph Workflows define visual, reusable processes in a global library. For a manual run,
the first Prompt that opens a session in graph order must select an Agent. That Agent
owns the task and supplies its execution environment and default directory. A workflow
may set a directory under that Agent's root. Each Graph run stays in one environment.
Other nodes that open sessions must use Agents bound to that environment if they select an Agent.

### Compose multi-provider processes

- **Prompt nodes** can start a session with node settings or the selected Agent's
  default AI Provider, model, and reasoning level. They can also inherit an
  upstream session.
- **Clarify nodes** deliberately pause the workflow for human discussion. You
  can continue chatting in the node's session and resume the graph after the
  decision is ready.
- **Shell nodes** run project commands alongside AI Provider work, making it possible
  to combine analysis with builds, tests, linters, scripts, or deployment
  steps.
- **If/Else nodes** route execution from variable-based conditions, while
  **Loop nodes** repeat a nested subgraph for a fixed count or until a condition
  is met.
- Graph branches can fan out and run concurrently, then join again. Workflow
  settings control concurrency, node and job timeouts, loop limits, and the
  maximum number of generated instances.

Variables carry structured results between nodes. Prompt and Shell nodes can
publish named outputs for downstream prompts, conditions, and scripts. Before a
workflow is saved or run, Sophia validates its topology, conditions, variable
references, parallel writes, and unsafe concurrent session reuse, and reports
all detected problems together.

### Observe, control, and recover runs

- The canvas shows live node and edge states while each AI Provider's conversation,
  reasoning, tool calls, command output, duration, and full error details remain
  available from the run.
- You can stop a run immediately, request a stop at the next step boundary, or
  cancel a pending step-stop.
- Failed, timed-out, interrupted, and step-stopped runs retain resumable state.
  Continuing a run preserves completed work and retries the unfinished portion,
  including the active round of nested loops.
- An active or resumable run can receive a new workflow version. Nodes that have
  not started use the new version, while running and completed nodes retain the
  configuration they actually executed.
- Per-node and end-of-run hooks can send notifications, record external status,
  or trigger follow-up scripts without changing the workflow result.

This makes Graph Workflows suitable for multi-provider code review, plan/implement/
verify pipelines, research with approval gates, repeated batch processing, and
other tasks that need more control and visibility than a single chat session.

### Code review demo

[`docs/demo/review-demo.json`](./docs/demo/review-demo.json) is a reusable
multi-provider code review workflow. It alternates between two primary reviewers,
asks the selected reviewer to double-check every finding, optionally sends the
surviving issue list to another AI Provider for adversarial verification, and then
uses the inherited session to fix confirmed problems. Nested loops repeat the
review and repair cycle so the result can converge over multiple passes.

The demo is a portable graph config. Before running it, select Agents for the nodes
that open sessions and adjust the `Code`, `Doc`, `MultiWorker`, `AIProviderCheck`, and
`Notice` variables. These commands validate the config and add it to the CLI-managed library.

```bash
sophia-cli workflow validate --config-file docs/demo/review-demo.json
sophia-cli workflow create --name "Code Review" \
  --description "Iterative multi-provider review, verification, and repair" \
  --config-file docs/demo/review-demo.json
```

## Scheduled Tasks

Open **Timer management** in Web or **Scheduled Tasks** in iOS to schedule a
Prompt or a saved Graph Workflow. Run once at a specified time or repeat on an
hourly, daily, weekly, or custom five-field Cron schedule. Repeating timers can
end on a date or after a set number of accepted executions.

The backend runs timers in their configured time zones and enforces each
timer's concurrency limit. You can disable a timer or use **Run now** to
consume one execution opportunity. Enabling requires permission to execute
the target. A changed workflow version needs approval before it can run.

Prompt timers save the selected Agent's environment, working directory, and AI
configuration. Graph timers run the approved workflow version in its bound
environment. Each execution refreshes the default AI Provider, model, and
reasoning level for nodes that select an Agent.

Execution history includes statuses, Job links, missed triggers, and full
errors. You can still open the history after deleting the timer. You can also
manage timers and inspect their history with `sophia-cli schedule`.

Automatic triggers require the backend. A remote run also requires its daemon
to be online. `make web-watch` can restart the backend when its port is free.

## Completion Hooks

Settings can define one default Shell hook for completion notifications and
other side effects. Graph end nodes may opt into it, and every interactive turn
considers it after completing, failing, or being stopped. By default, an
interactive turn skips the hook while an authenticated Web or iOS page is
visibly watching that Job. Hidden browser tabs, inactive or backgrounded iOS
apps, public share readers, and internal subscribers are excluded from the
viewer count. Interactive turns also skip the hook while messages remain queued.

The script receives `SOPHIA_*` context variables including the trigger source,
Job and session identifiers, run outcome, error text, latest assistant text,
and viewer state. It runs in the environment and working directory of the
current turn or Graph run. The backend uses `$LOCAL_MEMORY/var/sophia/tmp/shell/`
or falls back to the system temp directory. Remote daemons use `shell/` under
their state directory. Hook output is diagnostic and the task result is recorded
independently.

## Reader

Open **Reader** from the Web sidebar or visit `/reader/` on the same site.
In **Files**, select an authorized execution environment, add directories to
your library, and open Markdown with an outline, Mermaid diagrams, source view,
and comments. Accounts with sharing permission can create and revoke read-only
links.

**Push messages** opens the current account's archive and shows unread items by
default. Switch to read or all to browse previous messages. The iOS app displays
the same archived APNs message body under **Settings → Notifications & Integrations → Push messages**.
[iOS push setup](ios/README.md#配置任务推送)

## iOS Client

The native SwiftUI app connects to the same Sophia server as Web. AI Providers
run in the selected execution environment. [iOS source](./ios)

- **Connect and sign in.** Save multiple server addresses and switch between
  them. The app uses the server's Cookie sessions and two-step verification.
  Plaintext HTTP connections require confirmation.
- **Home and tasks.** Use the group chat or open a previous conversation.
  Tasks, session favorites, terminal, and files open in expandable bottom
  panels. Filter tasks by Agent, hide scheduled runs, or pin, rename, stop,
  and share jobs.
- **Conversations.** Choose a provider, model, and reasoning level in one
  menu. Set the execution environment and working directory for the next
  message. Stream Markdown, tool activity, images, and errors, and reuse
  presets or recent messages. The server persists queued follow-ups.
- **Files and attachments.** Attach photos, camera captures, and files, or
  bring attachments in from another app. Mark up or crop images before
  sending. Browse, preview, download, and edit authorized files.
- **Workflows and timers.** Launch a saved workflow with overrides. Follow
  node output, stop after the current step, resume a run, or resolve a Clarify
  discussion. Manage Prompt and Graph timers and open jobs from run history.
- **Usage and push.** Browse usage by time range, Agent, model, and tool.
  Open a conversation or workflow run from an APNs alert, and read archived
  messages with adjustable typography. [iOS push setup](ios/README.md#配置任务推送)

When the app returns to the foreground, it fetches the current state and resumes
live updates. Errors include the request method, URL, HTTP status, and response
body so they can be copied from the app.

Building requires macOS with Xcode 26 or newer, iOS 26 or newer, and
CocoaPods 1.15 or newer.

```bash
make pod-install   # install or refresh CocoaPods dependencies and the workspace
make build-ios     # build the device Debug configuration
make test-ios      # build the Simulator target without signing
make e2e-ios       # run the native XCUITest end-to-end suite in Simulator
```

Open `ios/Sophia.xcworkspace` in Xcode and select a signing team for the app
and its share extension. [iOS setup and verification](./ios/README.md)

## AI Provider Support

Sophia's built-in catalog supports the following ACP CLIs. Install tools on
the environment where they will run. The AI Provider management page can install,
upgrade, uninstall, and validate entries that provide those operations. You can
also add custom ACP launch definitions.

| AI Provider | Required CLI | ACP command used by Sophia | ACP setup |
|---|---|---|---|
| TraeCLI | `traex` | `traex acp serve` | Provided by the CLI |
| Grok | `grok` | `grok --no-auto-update agent stdio` | Provided by the CLI |
| OpenClaw | `openclaw` | `openclaw acp` | Provided by the CLI |
| Claude Code | `claude` | `claude-agent-acp` | **Requires the separate `@agentclientprotocol/claude-agent-acp` package** |
| Antigravity | `agy` | `antigravity-acp` | Automatically installs the required `antigravity-acp` package and Bun |
| Cursor | `cursor-agent` | `cursor-agent acp` | Provided by the CLI |
| GitHub Copilot | `copilot` | `copilot --acp --stdio` | Provided by the CLI |
| Droid | `droid` | `droid exec --output-format acp` | Provided by the CLI |
| Kimi | `kimi` | `kimi acp` | Provided by the CLI |
| Codex | `codex` | `codex-acp` | **Requires the separate `@agentclientprotocol/codex-acp` package** |
| CodeBuddy | `codebuddy` | `codebuddy --acp` | Provided by the CLI |
| Kiro | `kiro-cli` | `kiro-cli acp` | Provided by the CLI |
| OpenCode | `opencode` | `opencode acp` | Provided by the CLI |
| KiloCode | `kilocode` | `kilocode acp` | Installable from the AI Provider catalog through npm |
| QCode | `qoderclicn` | `qoderclicn --acp` | Provided by the CLI |
| Gemini | `gemini` | `gemini --acp` | Installable from the AI Provider catalog through npm |
| Devin | `devin` | `devin acp --process-model in-process` | Installable through the catalog's script |
| DeepSeek Harness | `dsh` | `dsh --profile acp` | Installable from the AI Provider catalog through npm |

The providers manage their accounts and subscriptions. Sophia offers login
flows, login file import, and synchronization for supported providers.

You only need one working AI Provider to start chatting. Unsupported or unavailable
AI Providers are skipped without preventing the rest of the application from loading.

## Quick Start

### Prerequisites

- Go `1.25` or newer
- Node.js `26.15.1` LTS and its bundled npm `11.21.3`. With nvm, run `nvm install` and `nvm use` in `web/`, then return to the repository root in the same shell to run Make targets. [Node version](web/.nvmrc) · [Package manager](web/package.json)
- Git, GNU Make, Bash, and common Unix tools such as `lsof`
- Credentials for at least one supported ACP AI Provider; its CLI can be installed
  before startup or later from **Settings > AI Providers**

The current build and service scripts target Linux and other Unix-like
environments.

### 1. Clone and configure local storage

```bash
git clone https://github.com/fanlv/sophia.git
cd sophia

export LOCAL_MEMORY="$HOME/.sophia-memory"
mkdir -p "$LOCAL_MEMORY"
```

`LOCAL_MEMORY` must be an absolute path. Sophia uses it as the root for its
persistent configuration, jobs, sessions, workflows, schedules, uploads, and
usage statistics.

### 2. Build and start Sophia

```bash
make web
```

On a normal source checkout, Sophia serves the built UI and API from a single
backend process at:

```text
http://127.0.0.1:8090
```

`make web` builds the frontend and backend, starts the backend as a detached
process, and writes logs to `/tmp/quartet-backend.log`.

### 3. Open the UI

On first launch, create the administrator account; later visits require a
Sophia login. Create or select an Agent, choose an available AI Provider and
model, then send a message. AI Provider installation, environment variables, and
role-specific AI Providers are managed under
**Settings > AI Providers**.

## Execution Environments

Sophia provides a `local` environment on the backend host. Pair macOS or Linux
hosts (arm64 or amd64) to add remote environments. Each host runs
`sophia-daemon-cli` and connects to the Sophia HTTPS entry address.

1. As an administrator, open **Settings → Execution environments → Add environment**.
   Enter a name and an HTTPS address reachable from the target host, then generate
   a one-time pairing code.
2. Run the generated install command on the target host as the system user who
   will execute jobs. The installer downloads a release, pairs the daemon, and
   starts its background service.
3. Once the environment is online, set authorized roots and user grants in its
   details. In Agent settings, select the environment, working directory, and
   default AI Provider. Use an absolute path or a template such as
   `$HOME/projects` or `${PROJECT_ROOT}/repo`. Variables expand on the execution
   host and must produce an absolute path.

Remote execution uses supported providers from the built-in catalog.

Use the interactive chat composer to choose an environment and working directory
for the next message. Changing location opens a new AI session in the same Job
and hands over context. Earlier sessions retain their history. Files, terminals,
AI Providers, and system resources can be accessed by environment. **Project
Conventions** lists directories whose `AGENTS.md` or `AGENTS.local.md` can be opened
from the file panel.

On the remote host, use `sophia-daemon-cli service status` and
`sophia-daemon-cli service logs` to inspect the service. Release builds check
for updates and switch when idle. Run `sophia-daemon-cli update` to check manually,
`sophia-daemon-cli service install --boot` to start before login, or
`sophia-daemon-cli uninstall` to remove the daemon. Users with terminal
permission can also connect from the CLI. [SSH commands](#ssh-to-an-execution-environment)

## External ACP AI Providers

The easiest setup path is **Settings > AI Providers > Install & Upgrade**, which shows
the exact catalog-defined commands before running them and retains complete
results. When installing an AI Provider manually, make sure the backend or
daemon that executes the job can find the CLI and its ACP adapter. Restart that
service after changing its `PATH`.

Claude Code and Codex do not expose the ACP commands used by Sophia through
their main CLI packages alone. After installing the `claude` or `codex` CLI,
install the corresponding ACP adapter separately:

```bash
npm install -g @agentclientprotocol/claude-agent-acp
npm install -g @agentclientprotocol/codex-acp
```

Sophia requires both `claude` and `claude-agent-acp` for Claude Code, and both
`codex` and `codex-acp` for Codex, in the selected execution environment.

## Service Commands

| Command | Description |
|---|---|
| `make build` | Build CLI, backend, and frontend artifacts |
| `make web` | Build the UI and backend, then start or restart the detached web service |
| `make web-status` | Show backend and watchdog status |
| `make web-logs` | Follow `/tmp/quartet-backend.log` |
| `make web-stop` | Stop the watchdog, backend, and orphaned `sophia-web` processes |
| `make backend-stop` | Stop only the backend and leave the watchdog running |
| `make web-watch` | Start a detached watchdog that revives the backend if its port goes down |
| `make web-watch-stop` | Stop the watchdog without stopping the backend |
| `make web-watch-logs` | Follow `/tmp/quartet-watchdog.log` |
| `make build-frontend` | Rebuild the SPA into `static/` without restarting the backend |
| `make build-web` | Build `bin/sophia-web` without restarting the service |
| `make build-cli` | Build `bin/sophia-cli` |
| `make install-project-tools` | Install `sophia-cli` and all project skills |
| `make test-go` | Run all Go tests |
| `make test-web` | Run frontend component tests |
| `make lint-web` | Run frontend ESLint checks |
| `make e2e` | Run frontend Playwright tests |
| `make build-ios` | Build the iOS app on macOS with Xcode |
| `make test-ios` | Build the iOS app for Simulator without signing |
| `make pod-install` | Install or refresh the iOS CocoaPods dependencies |
| `make e2e-ios` | Run the native iOS UI tests in Simulator |

## Configuration

| Variable | Required | Description |
|---|---:|---|
| `LOCAL_MEMORY` | Yes | Absolute path used for Sophia's persistent data and runtime state |
| `SOPHIA_LISTEN_ADDR` | No | Overrides the default listen address |
| `SOPHIA_CORS_ORIGINS` | No | Comma-separated cross-origin allowlist; unset means same-origin only |
| `SOPHIA_TRUSTED_PROXIES` | No | Comma-separated reverse-proxy IPs/CIDRs trusted to report the client IP and HTTPS scheme. Defaults to loopback only. Set to `none` to disable |
| `SOPHIA_LOG_LEVEL` | No | Initial log level: `debug`, `info`, `warn`, or `error` |
| `SOPHIA_LOG_HTTP_BODY` | No | Log HTTP request and response bodies; disabled by default and may expose secrets |
| `SOPHIA_STATIC_DIR` | No | Built frontend directory; defaults to `static` |
| `SOPHIA_CERTS_DIR` | No | Directory containing `cert.pem` and `key.pem`. Defaults to `$LOCAL_MEMORY/sophia/certs/` |
| `SOPHIA_ENABLE_HTTPS` | No | Set to `1`, `true`, or `yes` to enable HTTPS when both TLS files exist |
| `SOPHIA_MAX_ACP_AI_PROVIDERS` | No | Maximum number of cached ACP AI Provider instances |
| `SOPHIA_ACP_PROBE_CONCURRENCY` | No | Concurrent disposable ACP probes per backend, default 1. Startup, refreshes, validation and previews share this limit. Chat sessions use a separate pool. |
| `SOPHIA_PATH_ONLY` | No | Set to `1` to resolve CLIs using only `PATH` and skip fallback user installation directories. |
| `SOPHIA_MESSAGES_CACHE_BYTES` | No | In-memory message-history cache budget; `0` disables it |
| `SOPHIA_BASE_URL` | No | Backend URL for `sophia-cli`. Defaults to automatic loopback discovery on HTTPS 443, then HTTP 8090 |
| `SOPHIA_DAEMON_SSH_PORT` | No | Loopback SSH port on a daemon host. Defaults to 22. Set to 0 to disable the relay |

Sophia appends login outcomes, authenticated session sources, and write request outcomes by UTC date in `$LOCAL_MEMORY/var/sophia/state/auth/audit/`. Legacy installations use the corresponding directory under `var/quartet`. Audit entries use separate session identifiers.

Existing installations continue to use `$LOCAL_MEMORY/quartet/` and
`$LOCAL_MEMORY/var/quartet/` where present. New installations use `sophia/` and
`var/sophia/`. The `SOPHIA_*` environment variables take precedence over their
legacy `QUARTET_*` counterparts. Tool installation also provides the
`quartet-cli` command for existing scripts.

`make web` defaults to HTTP on `0.0.0.0:8090`. With `cert.pem` and `key.pem` in
the certificate directory, `SOPHIA_ENABLE_HTTPS=1 make web` starts a single
HTTPS listener on `0.0.0.0:443`. If either file is missing, Sophia uses HTTP.
A certificate load error in HTTPS mode stops startup.

`SOPHIA_LISTEN_ADDR` overrides the listen address for either protocol. Use the
same HTTPS and certificate settings for `make web-status`, `make web-stop`, and
`make web-watch`. On macOS, `make autostart-install` saves these settings for
future starts.

When `SOPHIA_BASE_URL` is unset, the CLI checks for a Sophia backend at
`https://127.0.0.1:443` and falls back to `http://127.0.0.1:8090`.
Automatic loopback HTTPS skips certificate verification. An explicitly configured
HTTPS URL uses normal certificate verification. CLI sessions are saved per backend URL.

Sophia protects private user APIs with Cookie sessions. On first start, use the
Web setup page to create the first administrator. Administrators can then create
users and assign roles. Web, iOS, and `sophia-cli` use cookies, and remote daemons
authenticate with their own pairing credentials. [Permissions and access control](docs/arch/permissions/README.md)

Turn on two-step verification under **Settings → Account security** in Web or iOS.
Each new sign-in requires your password and a six-digit code. Enabling it signs
out your other sessions. Store the recovery codes offline. If you lose both the
authenticator and your recovery codes, run
`sophia-cli auth recover --username <username>` on the backend host with the same
`LOCAL_MEMORY`, then use the resulting code to set up a new authenticator in Web or iOS.

## Data and Privacy

Sophia stores instance data in local files on the backend.

```text
$LOCAL_MEMORY/
├── sophia/
│   ├── config/       # auth, Agents, prompts, workflows, schedules, and message presets
│   ├── data/         # settings, AI Provider catalog, jobs, uploads, Reader, IM, and shares
│   └── usage-stats/  # month-sharded usage statistics
└── var/sophia/
    ├── state/        # Agent directory bindings, session state, timer history, and push archives
    ├── secrets/      # local credentials such as deployment private keys
    ├── cache/        # reconstructable caches
    └── tmp/          # process-owned temporary files; hooks use tmp/shell/
```

Writes to important records are atomic. `LOCAL_MEMORY` contains the Sophia
backend data. Project directories, external CLI credentials, and daemon pairing
state are stored on their respective machines. Roles and environment grants control
available operations. Jobs, session favorites, Reader libraries, and push archives
are scoped to the signed-in account.

In **Settings → User management**, administrators can assign the **Chat Only**
role and select which Agents the account may use. Chat users can start, continue,
and stop their own conversations on Web and iOS. Each Agent uses its configured
execution environment and tools. [Chat-only accounts and existing conversations](docs/feature/feature-2026-12-31-user-isolation-and-chat-only.md)

Messages and files are still sent to whichever AI Provider and model provider you
select. Review that provider's privacy policy and the permissions granted to
its local CLI.

## Architecture

```mermaid
flowchart LR
    UI["React + Vite workbench and Reader"]
    IOS["SwiftUI iOS app"]
    CLI["sophia-cli + project skills"]
    API["Go + Hertz backend"]
    ACP["Local ACP processes"]
    DAEMON["Remote sophia-daemon-cli"]
    REMOTE["Remote ACP, Shell, and files"]
    DATA["Local file storage"]
    IM["Feishu / Lark and WeChat"]

    UI <-->|HTTP + SSE| API
    IOS <-->|HTTP + SSE| API
    CLI <-->|authenticated HTTP| API
    API <-->|ACP over stdio| ACP
    DAEMON -->|Connection and execution streams| API
    DAEMON <-->|Runs on its host| REMOTE
    API <-->|atomic reads and writes| DATA
    IM <-->|messages and media| API
```

HTTP handlers validate and authorize requests, business services own behavior,
repositories own persistence, and `backend/types/path` owns the storage layout.
All AI Providers use the shared ACP session and event pipeline.
The root `go.mod` covers the backend, both CLIs, and the iOS Go contract tests.

| Path | Purpose |
|---|---|
| `backend/cmd/web` | Web server, API routes, middleware, and application assembly |
| `backend/services` | Auth, AI Provider, job, graph, schedule, Agent, execution environment, Reader, and other services |
| `backend/repository` | Local persistence |
| `backend/pkg` | ACP, messaging, file storage, logging, and common infrastructure |
| `backend/types/model` | Shared request, response, and domain models |
| `backend/types/path` | Canonical paths for configuration, business data, and runtime state |
| `cmd/sophia-cli` | Authenticated CLI for Sophia automation and remote environment SSH |
| `cmd/sophia-daemon-cli` | Pair, run, and manage the remote daemon |
| `web` | React workbench and standalone Reader entry |
| `ios` | Native SwiftUI client (Sophia) |
| `skill` | Project skills driven by `sophia-cli` |

## CLI and Project Skills

Install `sophia-cli` and the bundled project skills for supported AI coding tools.

```bash
make install-project-tools
```

The command installs `sophia-cli` to `~/.local/bin` by default and registers:

- `sophia-workflow` for creating, inspecting, validating, updating, deleting,
  and running workflows in the CLI-managed library. User-authored workflows
  remain read-only to the CLI.
- `sophia-schedule` for managing Prompt and Graph timers and viewing their
  execution history.
- `sophia-notify` for sending notifications and workflow results. It uses APNs by
  default and supports WeChat through iLink when requested.
- `sophia-job` for starting and continuing conversations, waiting for a specific
  reply, reading Session history, and managing Jobs and their queues.
- `sophia-ssh` for logging into paired execution environments and running SSH commands.
- `sophia-settings` for reading and updating Sophia settings through the signed-in session.

The CLI also lists Agents and installed AI Providers.
To install only one project skill, set its name explicitly:

```bash
make install-skill SKILL_NAME=sophia-workflow
```

Run `make check-project-skills` to compare the installed copies against the checkout. The installer backs up local changes to `~/.local/state/sophia/skill-backups` before updating. Keep machine-specific SSH notes in `~/.config/sophia/ssh-hosts.md`.

### Manage settings

```bash
sophia-cli settings list
sophia-cli settings get general
printf '%s\n' '{"file_link_origin":"https://sophia.example.com"}' | sophia-cli settings set general --file -
```

See the supported settings, API mapping, and JSON fields. [Settings reference](skill/settings/references/settings.md)

### SSH to an execution environment

```sh
sophia-cli auth login
sophia-cli ssh environments --json
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>'
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>' --batch -- 'pwd'
```

The environment must be paired, online, and accessible with terminal permission.
Its daemon must support SSH relay and its SSH server must accept loopback
connections. On macOS, the SSH server is available through Remote Login.
The CLI passes connection options to OpenSSH through `ProxyCommand` and
uses the environment ID as part of the host key alias. Use `--identity` to
select a key or `--ssh-config` to read a specific OpenSSH client configuration.

## Development

```bash
make build           # Build all application artifacts
make build-all       # Build all Go applications
make build-cli       # Build sophia-cli
make build-frontend  # Type-check and build the React application
make test-go          # Run all Go tests
make test-ios        # Build the iOS Simulator target on macOS without signing
make e2e-ios         # Run native iOS UI tests in Simulator
make test-web        # Run frontend component tests
make lint-web        # Run frontend ESLint checks
make e2e             # Run Playwright end-to-end tests
make test            # Run Go tests, frontend tests, and E2E tests
go test ./...        # Run Go tests
```

On macOS, Sophia worktrees share a per-user lock for Go builds and tests, frontend builds, Vitest, Playwright and Xcode tasks launched through Make. Invoking the underlying tools directly bypasses the lock. Vitest uses at most two workers by default.

Playwright uses an isolated home, a simulated ACP provider and one worker by default. Set `QUARTET_E2E_WORKERS` to adjust concurrency. `QUARTET_E2E_REAL_PROVIDERS=1 make e2e` uses local CLIs and credentials with a single worker and can incur model charges.

You can run these frontend commands from `web/`.

```bash
npm run dev
npm run build
npm run lint
npm test
```

## Contributing

Issues and pull requests are welcome. Before submitting a change, keep behavior
within the existing service boundaries and run the checks relevant to the code
you changed.

## License

Sophia is licensed under the [Apache License 2.0](LICENSE).
