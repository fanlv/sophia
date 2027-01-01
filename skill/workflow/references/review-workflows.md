# 复核与循环示例

**用户偏好**：新建工作流（尤其是「Review / 审查 / 多 AI 提供商校验」类任务）时，应尽量组合下面四种模式。它们的目的是用「多源 + 复核 + 对抗 + 重复」把单个 AI 提供商的幻觉/误报压下去、并让任务能反复迭代直到收敛。完整示例包含以下组合。 [代码评审示例](code-review-demo.json)

### 模式 A：多 AI 提供商选择（按条件分流到不同 AI 提供商）
用一个 `ifElse` 在循环里按条件把任务分给**不同的 AI 提供商**（选择配置了不同模型或提供商的 Agent），让多个模型轮流或并行参与，避免单一模型偏见。
- 典型条件：`{{MultiWorker}} == "1" 且 {{SOPHIA_LOOP_INDEX}} 是偶数` —— 开了多 worker 时，偶数轮走 A 模型、奇数轮走 B 模型。
- 结构：`ifElse` 的 `yes`/`no` 各连一个 `prompt`（填写不同的 `agentId`，都用 `sessionStrategy: new`），两条分支再汇合到下一个节点。
- 注意：两个分支是互斥的（同一轮只走一条），所以它们汇合到同一个下游节点是合法的，不构成「并行写冲突」。

### 模式 B：Double Check（同一会话内自我复核）
在出 review 结论的 AI 提供商后面，紧跟一个 `sessionStrategy: inherit` 的 `prompt`，让**同一个会话**重新审视自己刚才的输出，剔除不成立的问题。
- prompt 形如：「你重新 double check 一下上面输出的每一个问题，确认是不是真的是问题。重新输出真的是问题的 issue list。」
- 用 `lastAssistantAlias`（如 `issues`）把复核后的结论存成变量，供下游引用。
- 因为 inherit，它能看到上一个节点的完整上下文 —— 这是「自我复核」，成本低。

### 模式 C：对抗验证（换一个全新 AI 提供商来挑刺）
用一个 `ifElse`（如 `{{AIProviderCheck}} == "1"`）决定是否开启对抗验证：开启时，把上一步的结论（`{{issues}}`）喂给一个**全新会话的不同 AI 提供商**（`sessionStrategy: new` + 不同 `agentId`），让它独立判断「这些问题是不是真的问题」。
- 这是「换个脑子复审」，比 Double Check 更强：新 AI 提供商没有前序上下文包袱，更容易发现误报。
- `yes` 分支 → 对抗验证 AI 提供商 → 汇合；`no` 分支 → 直接跳过，进入下一步。两分支汇合到同一下游节点（如「修复确认问题」）。

### 模式 D：用循环包裹需要重试或迭代的节点
评审、修复等步骤需要多轮收敛时可以放进 `loop`。一次性执行的步骤直接连在主图上。
- **为什么**：单次 AI 提供商执行常常不收敛（review 没查全、修复没修干净、生成没达标）。用 loop 包住，就能多跑几轮直到满意，而不是一锤子买卖。
- **怎么选模式**：
  - **想固定跑 N 轮**（如「review→修复」循环 10 次）：`loopMode: "fixed"`, `fixedCount: N`。
  - **想跑到满足条件为止**（如「直到没有问题」）：`loopMode: "until"`, `untilCondition: "{{has_issues}} != \"1\""`（do-while，至少一轮，轮末求值），配 `maxIterations` 兜底。
- **嵌套**：外层 loop 控制「总迭代轮数」，内层 loop 控制「一轮内的重试/校验」，执行节点放在**最内层**子图里。demo 就是 `loop-1`(fixed 10) 包 `loop-6`(一轮的 review-修复) 包所有 prompt/ifElse。
- **读轮次**：子图内可用 `{{SOPHIA_LOOP_INDEX}}`（0-based 当前轮，也用于模式 A 的「偶数轮」分流）。
- **提前跳出**：shell 里 `sophia_break`/`sophia_stop` 跳出当前循环、`sophia_return` 提前成功结束整个 run；until 循环则靠 `untilCondition` 自然收敛。
- loop 子图有一个入口 start 和至少一个出口 end。子图内部的边留在同一容器，主图的边连接 loop 容器节点。 [节点与边的约束](graph-config.md)

最小示例（执行节点被 loop 包裹，until 重试直到成功）：
```json
{
  "nodes": [
    { "id": "start", "type": "start", "layout": { "x": 40, "y": 160 } },
    { "id": "loop", "type": "loop", "config": { "loopMode": "until", "untilCondition": "{{ok}} == \"true\"", "maxIterations": 5 }, "layout": { "x": 300, "y": 40, "width": 820, "height": 360 } },
    { "id": "l_start", "type": "start", "parentId": "loop", "layout": { "x": 0, "y": 167 } },
    { "id": "work", "type": "shell", "parentId": "loop", "config": { "script": "echo work; sophia_set ok true", "outputVariables": ["ok"] }, "layout": { "x": 140, "y": 134 } },
    { "id": "l_end", "type": "end", "parentId": "loop", "layout": { "x": 758, "y": 167 } },
    { "id": "end", "type": "end", "layout": { "x": 1180, "y": 160 } }
  ],
  "edges": [
    { "id": "e1", "sourceNodeId": "start", "targetNodeId": "loop", "sourcePort": "default" },
    { "id": "e2", "sourceNodeId": "loop", "targetNodeId": "end", "sourcePort": "default" },
    { "id": "e3", "sourceNodeId": "l_start", "targetNodeId": "work", "sourcePort": "default" },
    { "id": "e4", "sourceNodeId": "work", "targetNodeId": "l_end", "sourcePort": "default" }
  ]
}
```
> `clarify` 节点必须放在主图。发通知等只执行一次的步骤可放在循环之后。

### 组合范式（这几者怎么串起来）
外层 `loop`（控制总轮数）→ 内层 `loop`（一轮内可重试）→ 内层子图里：
```
模式A(多AIProvider选择) → review 出结论 → 模式B(Double Check, inherit, 存 {{issues}})
  → 模式C(对抗验证 ifElse) ──yes──> 全新AIProvider复审 ──┐
                          └──no──────────────────────┴─> 修复确认问题(inherit) → end
```
（整段都跑在模式 D 的 loop 包裹里 —— 这正是 demo 的形态。）
配套变量（按需放进 `variables`，可用 `disabledVars` 临时关掉）：
- `MultiWorker`（`"0"/"1"`）：是否启用多 AI 提供商分流（模式 A）。
- `AIProviderCheck`（`"0"/"1"`）：是否启用对抗验证（模式 C）。
- `PR` / `Doc` / `Code`：被 review 的 PR 地址、技术文档目录、代码目录。
- `Notice` / `Info`：给 AI 提供商的额外提示位（常放 `disabledVars` 里默认关闭）。

把示例中的 Agent ID、`PR`、`Doc` 和 `Code` 换成实际值，然后用 `sophia-cli workflow validate --config-file '<file>'` 校验，再用 `sophia-cli workflow create --name '代码评审' --config-file '<file>'` 保存。 [代码评审示例](code-review-demo.json)
