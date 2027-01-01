---
name: sophia-workflow
description: "创建、校验、查看、修改或手动运行 Sophia 图工作流。适用于编排包含 Prompt、Shell、分支、循环和多模型复核的 Graph Workflow。"
metadata:
  requires:
    bins: ["sophia-cli"]
  cliHelp: "sophia-cli workflow --help"
---

# Sophia 图工作流

用 `sophia-cli workflow` 操作 `SOPHIA_BASE_URL` 指定的后端。首次使用在交互终端运行 `sophia-cli auth login`。用 `sophia-cli settings get profile` 核对账号，命令失败时保留完整错误。项目 CLI 通过仓库里的 `make install-skill-cli` 安装。

## 查找、校验和保存

```sh
sophia-cli workflow list --type all --json
sophia-cli workflow get '<workflow-id>'
sophia-cli agent list --json
sophia-cli workflow validate --config-file config.json
sophia-cli workflow create --name '示例工作流' --config-file config.json
sophia-cli workflow update '<workflow-id>' --config-file config.json
```

- `list` 默认只列 CLI 管理的工作流。两种工作流都可查看和运行。`create` 写入 `cli` 库，`update` 和 `delete` 只处理 `cli` 库的工作流。CLI 写入时会核对工作流版本。
- 修改已有配置时先读取当前工作流，保留与请求无关的字段。JSON 可以直接提供 GraphConfig，也可以包装在 `config` 字段中。`create` 和 `validate` 可从 stdin 读取，`update` 用 `--config-file -` 显式传入配置。
- 编写图时查节点字段、作用域、输出变量、条件表达式和布局。新建图时为每个节点提供布局坐标，按用户要求设置超时。 [图配置与校验](references/graph-config.md)
- 用户要求多轮复核、重试或交叉验证时参考循环和会话组合。 [工作流编排示例](references/review-workflows.md)

## 手动运行

```sh
sophia-cli workflow run '<workflow-id>'
sophia-cli job get '<job-id>'
```

`run` 需要一个新建 Session 的 Prompt 节点，并使用该节点 Agent 的执行环境和工作目录。其他选择 Agent 的节点也必须绑定同一个执行环境。`--workdir` 可覆盖本次运行目录，路径必须位于启动 Agent 的目录内。纯 Shell 图通过静态校验后，可以用定时任务的 Agent 绑定运行。

启动后保留返回的 `runId` 和 `jobId`，用 **sophia-job** 查进度或停止。定时执行用 **sophia-schedule**，发送通知用 **sophia-notify**。用户明确要求删除时用 `sophia-cli workflow delete '<workflow-id>'`。
