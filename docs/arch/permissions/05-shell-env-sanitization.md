# 05 · Shell 与 Hook 的执行环境

Graph Shell 节点与任务 Hook 在选定的执行环境中运行。本机使用 Sophia 后端的进程环境，远端使用对应 daemon 的进程环境。
两者继承执行进程的环境变量。Graph Shell 节点附加工作流变量和循环变量，远端还会加入 daemon 的业务环境变量。
禁用的工作流变量以空值导出。 [Graph Shell](../../../backend/services/graph/runtime.go) · [Shell 执行](../../../backend/pkg/daemon/shell.go)

## 脚本与控制文件

Shell 使用工作流的工作目录。本机临时脚本和控制文件写在 `$LOCAL_MEMORY/var/sophia/tmp/shell/`，
必要时使用系统临时目录。远端 daemon 验证工作目录落在授权根目录内，临时文件写在自身状态目录的 `shell/`。

启动 Shell 前，为本次执行追加 `SOPHIA_CONTROL` 及兼容别名 `QUARTET_CONTROL`。
两个变量指向同一个临时控制文件，用于读取脚本提交的工作流变量与控制指令。 [控制语义](../../../backend/services/graph/shell_control.go)

## 任务 Hook

Hook 同样继承目标进程环境，然后加入工作流变量和 `SOPHIA_*` 上下文。上下文值优先，并提供旧脚本使用的
`QUARTET_*` 别名。脚本运行在对应任务或轮次的工作目录下，输出用于展示与诊断。 [Hook 环境](../../../backend/pkg/shellhook/shellhook.go) · [完成 Hook](../../../README.zh-CN.md#完成-hook)
