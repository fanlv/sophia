# Agent 与任务的工作目录

## Agent 配置

Agent 保存执行环境、默认工作目录和绑定版本。本机路径在后端解析，远端路径在配对 daemon 上解析。
工作目录支持绝对路径、`$VAR` 和 `${VAR}` 模板。`$$` 表示字面量美元符号。变量未设置或为空、
展开结果为相对路径、目录不可用时会返回错误。早期记录的空环境 ID 使用 `local`。

远端目录需要落在该环境的授权根目录内。浏览、编辑、分享和终端还要检查相应权限。
「项目约定」中的目录清单给文件面板提供 `AGENTS.md` 和 `AGENTS.local.md` 的选择项，
文件读取仍按所属环境和文件权限校验。

## 创建与继续执行

新建普通任务时通过 Agent 得到默认环境和目录，并可选择有执行权限的目标。普通任务续聊使用会话记录的环境和目录。
发送消息时显式切换环境或目录，会在当前 Job 内新建 Session 并交接上下文。已受理的队列项记录该次发送的目标。

Graph 手动运行根据首个新建会话的 Prompt 节点选定 Agent 和环境。该次运行固定使用这个环境，配置目录必须位于
Agent 根目录内。定时器按确认的目标执行，目标变更按定时器确认规则处理。历史消息由 Sophia 后端保存，
目录或远端 daemon 暂时不可用时仍可读取。

[Agent 目录校验](../../../backend/services/agent/service.go) · [对话目标](../../../backend/cmd/web/handler/job_execution_target.go) · [Graph 目标](../../../backend/services/graph/service.go) · [文件白名单](01-filesystem-whitelist.md)
