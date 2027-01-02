# 图配置与校验

## 0. 默认超时策略

新建 workflow 时，默认**不要**给任何节点设置超时时间：不要主动写 `config.timeoutSeconds`，也不要为了节点超时主动写 `runConfig.defaultNodeTimeoutSec`。只有当用户明确提出“设置超时”“最长运行 N 秒/分钟”“超过 N 就停止”等要求时，才按用户要求设置；若设置，优先只给被要求限制的节点设置 `config.timeoutSeconds`，需要全局节点默认超时时才用 `runConfig.defaultNodeTimeoutSec`。`0` 表示不限。

## 1. 顶层结构

JSON 文件可直接写 GraphConfig，也可通过 `config` 字段传入配置。新建时用 `--name` 和 `--description` 提供工作流信息。

```json
{
  "name": "工作流名称（必填，非空）",
  "description": "可选",
  "config": { "nodes": [...], "edges": [...], "variables": {...}, "runConfig": {...} }
}
```

`config`（GraphConfig）字段：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `nodes` | 节点数组 | 是 | 见 §2 |
| `edges` | 边数组 | 是 | 见 §3 |
| `variables` | `{string:string}` | 否 | 初始变量表，键须合法且非保留名（§5） |
| `disabledVars` | `string[]` | 否 | 被禁用变量名（运行时按空串参与） |
| `runConfig` | 对象 | 否 | 运行配置，见 §7 |
| `workdir` | string | 否 | 启动时建议使用的目录，也可通过 `--workdir` 指定本次运行目录 |
| `canvas` | 对象 | 否 | 纯画布视图状态，不影响执行/校验，可省略 |

> `metadata` 等纯展示字段对校验无影响，可省略。**但模型新建 workflow 时必须给每个节点写 `layout`**，否则前端只能用兜底坐标，复杂图会挤在一条线或互相遮挡。

## 2. 节点 GraphNode

通用字段：`id`（必填、全局唯一）、`type`（必填）、`title`（可选）、`parentId`（仅 loop 子图用）、`config`（类型专属）、`layout`（见 §4）。

节点类型与 config 约束：

### start / end（控制节点）
- `start` 的 config 为空。`end` 可用 `endHookMode: "custom"` 配合 `hookScript` 和可选的 `hookProxyMode`，也可选择 `default` 或 `off`。
- `start`：无入边、有 ≥1 出边。`end`：有 ≥1 入边、无出边。
- 可以有多个 start、多个 end。

### shell（执行脚本）
- `config.script`：Shell 脚本（实践上必给）。
- `config.shellProxyMode`（可选）：`inherit` 沿用执行环境的 Shell 设置，`sophia` 使用该环境的 Sophia 代理，`direct` 使用直连。省略时继承。
- `config.outputVariables`（可选）：输出变量名数组，每个须合法、非保留、本节点内不重名。
- `config.lastAssistantAlias`（可选）：给本节点输出起别名（规则同上）。
- `config.timeoutSeconds`（可选，整数 ≥0，0=不限）：新建 workflow 时默认不写，除非用户明确要求给该节点设置超时。
- Shell 用 `sophia_set "名" "值"` 写输出变量（§5）。

### prompt（Agent 节点）
- `config.prompt`：提示词（实践上必给）。
- `config.sessionStrategy`：`new`（默认）或 `inherit`。
- `config.agentId`：新建会话时必填，从 `sophia-cli agent list` 获取。新会话使用该 Agent 的默认 AI 提供商、模型、思考级别和 AGENTS.md。运行目录由工作流的启动配置决定。
- `inherit` 复用上游会话，可省略 `agentId`。
- 旧工作流仍可读取原有的提供商字段。将节点迁移到 Agent 时，填写 `agentId` 并移除旧的 `aiProviderType`、`modelId`、`acpMode` 和 `acpThoughtLevel`。
- `outputVariables` / `lastAssistantAlias` / `timeoutSeconds`：同 shell；`timeoutSeconds` 默认不写。
- `config.hookProxyMode`（可选）：为 `hookScript` 设置代理，取值同 `shellProxyMode`。继承时读取执行环境的通知 Hook 设置。
- 输出变量靠模型输出具名 `SOPHIA_OUTPUT_BEGIN` / `SOPHIA_OUTPUT_END` 多行块（§5）。

### clarify（澄清 AI 提供商节点，与用户讨论后续跑）
- 与 prompt 使用相同的 Agent 和输出规则。
- **额外约束**：`parentId` 必须为空 —— **clarify 不能放进 loop 子图**。

### ifElse（条件分支，只路由不产出）
- `config.condition`：**必填**，语法见 §6。
- **不得**声明 `outputVariables` / `lastAssistantAlias`。
- 出边：**必须恰好一条 `yes` + 一条 `no`**（见 §3）。

### loop（循环容器）
- `config.loopMode`：**必填**，`fixed` 或 `until`。
- fixed：`config.fixedCount` ≥0（0=跳过子图直接走出边；**别忘了填**，缺省为 0 会导致整个子图一轮都不跑）。
- until：`config.untilCondition` **必填**且语法合法（do-while，至少跑一轮，轮末求值）。
- `config.maxIterations`（可选，0..1000，0=用默认）。
- **两种模式的字段互斥且不混用**：`fixed` 模式下 `untilCondition` 被忽略；`until` 模式下 `fixedCount` 被忽略。不要两个都填以免误解语义。
- **不得**声明 `outputVariables` / `lastAssistantAlias`。
- **子图**：所有 `parentId == loop节点id` 的节点构成其子图，必须：
  - 非空；
  - **恰好一个** loop 内 start（`type=start, parentId=loopId`）作入口；
  - **至少一个** loop 内 end（`type=end, parentId=loopId`）作出口；
  - 内部从入口可达、且都能到达内部 end；
  - 边不跨容器（见 §3）。

## 3. 边 GraphEdge

字段：`id`（必填、唯一）、`sourceNodeId`、`targetNodeId`（必须指向存在节点）、`sourcePort`（见下）。

**sourcePort 规则**：
- **ifElse 出边**：必须是 `yes` 或 `no`，且恰好各一条。
- **其它所有节点出边**：用 `default`（或省略），**不得**用 `yes`/`no`。

**scope（容器）规则**：边的 source 和 target 必须**同 scope**（`parentId` 相同）。
- 主图节点（parentId 空）之间互连，或连到 loop **容器节点本身**。
- loop 子图内节点之间互连。
- **外部不能直接连进 loop 子图内部**，子图内部也不能直接连到外部 —— 只能经由 loop 容器节点进出。

## 4. 画布布局 layout（新建时必写）

`layout` 只影响前端展示，不参与后端执行校验；但为了让用户打开模型生成的 workflow 时能直接看懂结构，**create/update config 时要为每个 node 提供非重叠坐标**。

基础规则：
- 主图从左到右排：start 在左，end 在右；同一执行顺序每列水平间距建议 `260`，普通节点纵向间距建议 `140`。
- 普通节点可按约 `200x92` 的视觉占位规划；不要让两个普通节点的 `x/y` 完全相同，分支节点要上下错开。
- `ifElse` 的 `yes` / `no` 分支放到下一列的上下两行，汇合节点放到再下一列的中间。
- loop 容器节点必须写 `layout.width` / `layout.height`，默认用 `560x320` 起步；子图复杂时按内容加大，保证内部业务节点不贴边。
- loop 子图节点的 `layout.x/y` 是**相对父 loop 容器**的坐标，不是全局坐标。
- loop 内的 start/end 是入口/出口端口，前端会按容器尺寸钉在边界上；仍建议写入合理坐标：start `{x:0,y:height/2-13}`，end `{x:width-62,y:height/2-13}`。
- 嵌套 loop 时，内层 loop 也是父 loop 内的一个普通大节点：内层 `layout.x/y` 用父容器相对坐标，内层子节点再用内层相对坐标。
- 可加 `canvas.viewport`，推荐 `{ "x": 0, "y": 0, "zoom": 0.8 }`；不确定时省略。

推荐坐标模板：
- 线性主图：`start(40,160) -> node1(300,160) -> node2(560,160) -> end(820,160)`。
- 二分支：`if(300,160) -> yes(560,80), no(560,240) -> join/end(820,160)`。
- loop 容器：主图 `loop(300,40,width=820,height=360)`；内部 `loop_start(0,167) -> work(140,134) -> loop_end(758,167)`。
- 复杂图先按 DAG 分层：第 `col` 列 `x = 40 + col*260`，同列第 `row` 个 `y = 80 + row*140`；主图和每个 loop 子图分别计算。

## 5. 变量系统

**初始变量** `config.variables`：`{名:值}`，键须 `[A-Za-z_][A-Za-z0-9_]*` 且非保留名。

**输出变量**：
- Shell 脚本里：
  - `sophia_set "名" "值"` → 写一个输出变量（安全承载空值/空格/等号）。
  - `sophia_break` / `sophia_stop` → 提前结束当前循环（仅 loop 内）。
  - `sophia_return` → 提前成功结束整个 run。
- Prompt/Clarify 模型输出里：为每个变量输出具名多行块，起止标记分别为 `SOPHIA_OUTPUT_BEGIN:名` 和 `SOPHIA_OUTPUT_END:名`。标记各自独占一行，块内内容按原文保存，可为空或包含换行、引号、等号，无需 JSON/Base64 转义。
  - 声明在 `outputVariables` 的变量**必须被产出**，否则节点失败；未声明的具名输出块也会流向下游。同名输出多次时取最后一个。
  - 旧的单行 `SOPHIA_OUTPUT:名=值` 仍可读取，但新工作流统一使用多行块。
  - 系统会自动在 prompt 末尾追加输出协议引导，**你写 config 时不用自己加这段后缀**。

**`_last_assistant_msg`（内置保留变量）**：本节点的原始最终输出（Prompt/Clarify=模型原始输出，Shell=stdout 全量）。可用 `config.lastAssistantAlias` 起个别名给下游 `{{别名}}` 引用。

**引擎注入的只读变量**（不可声明，可在 `{{}}`/条件/Shell env 读）：
- `_current_time`：当前时间 RFC3339（所有节点可读）。
- 仅 loop 子图内：`SOPHIA_LOOP_INDEX`（当前轮 0-based）、`SOPHIA_LOOP_FIXED_COUNT`（fixed 模式次数，until 为空）、`SOPHIA_LOOP_MAX_ITERS`（最大轮数兜底）。

**保留命名空间**：初始变量、输出变量和别名不能以 `_` 或 `QUARTET_` 开头，也不能与 `SOPHIA_CONTROL` 或内置的 `SOPHIA_LOOP_*` 变量同名。Sophia 后端兼容旧工作流中的 `quartet_set` 和 `QUARTET_*`。

**文本替换 `{{名}}`**（用于 shell script、prompt）：已知变量→替换为值；禁用变量→空串；**未知变量→保留 `{{名}}` 字面量不报错**。单趟替换。

## 6. 条件表达式语法（ifElse 的 condition、loop 的 untilCondition 通用）

**最易写错，务必精确**：

- **逻辑运算符只能用中文**：`且`、`或`、`非`（不支持 `&&`/`||`/`!`/and/or）。优先级 `()` > `非` > 比较 > `且` > `或`。
- **变量必须写 `{{名}}`**；不支持裸变量当真值（`{{x}}` 单独出现非法，必须显式比较如 `{{x}} == "true"`）。
- **字符串字面量用英文双引号** `"..."`，仅支持 `\"` 和 `\\` 转义。
- **无 number/bool 字面量**，一律按字符串比较（如 `{{n}} == "0"`、`{{ok}} == "true"`）。
- 比较运算符：`==` `!=` `>` `>=` `<` `<=` `StartWith` `EndWith`。
  - ⚠️ `>` `>=` `<` `<=` 是**字符串字典序**比较：`"10" > "9"` 为 **false**（'1' < '9'）。数字大小比较会踩坑。
- 一元后缀：`{{n}} 是偶数`（能解析为整数且偶数为真，否则 false 不报错）。
- 比较选项（跟在比较式后，可叠加）：`忽略大小写`、`忽略空格`。
- **未知/不存在的变量在条件里解析为空字符串，不报错**（`{{未定义}} == ""` 为 true）。

合法示例：`{{status}} == "done"`、`{{count}} != "0" 且 {{ready}} == "true"`、`非 ({{name}} StartWith "tmp_")`、`{{i}} 是偶数`。

## 7. runConfig 边界

| 字段 | 范围 | 默认 |
|---|---|---|
| `concurrencyLimit` | 0..16（0=默认 8，1=串行） | 8 |
| `defaultNodeTimeoutSec` | ≥0（0=不限） | 0（不限） |
| `jobTimeoutSec` | ≥0（0=不限） | 0 |
| `defaultLoopMaxIters` | 0..1000（0=100） | 100 |
| `instanceLimit` | ≥0 | 100000 |

可整段省略，用默认值。新建 workflow 时不要为了超时主动写 `defaultNodeTimeoutSec` 或 `jobTimeoutSec`；只有用户明确要求全局节点超时或整个 run 超时时才设置。

## 8. 示例

### 8.1 纯 Shell 图

这个示例可用于静态校验，也可在定时任务中使用其 Agent 绑定运行。

```json
{
  "name": "minimal-shell",
  "config": {
    "nodes": [
      { "id": "start_1", "type": "start", "layout": { "x": 40, "y": 160 } },
      { "id": "shell_1", "type": "shell", "title": "打印", "config": { "script": "echo hello" }, "layout": { "x": 300, "y": 160 } },
      { "id": "end_1", "type": "end", "layout": { "x": 560, "y": 160 } }
    ],
    "edges": [
      { "id": "e1", "sourceNodeId": "start_1", "targetNodeId": "shell_1", "sourcePort": "default" },
      { "id": "e2", "sourceNodeId": "shell_1", "targetNodeId": "end_1", "sourcePort": "default" }
    ]
  }
}
```

### 8.2 可手动运行的 Prompt 图

```json
{
  "name": "minimal-prompt",
  "config": {
    "nodes": [
      { "id": "start_1", "type": "start", "layout": { "x": 40, "y": 160 } },
      { "id": "p1", "type": "prompt", "title": "问答",
        "config": { "prompt": "请回答用户问题", "sessionStrategy": "new", "agentId": "<Agent ID>", "outputVariables": ["answer"] },
        "layout": { "x": 300, "y": 160 } },
      { "id": "end_1", "type": "end", "layout": { "x": 560, "y": 160 } }
    ],
    "edges": [
      { "id": "e1", "sourceNodeId": "start_1", "targetNodeId": "p1", "sourcePort": "default" },
      { "id": "e2", "sourceNodeId": "p1", "targetNodeId": "end_1", "sourcePort": "default" }
    ]
  }
}
```
> 将示例中的 Agent ID 换成已经配置默认 AI 提供商的 Agent。完成静态校验和保存后，可用 `sophia-cli workflow run` 启动。

### 8.3 分支：ifElse（一 yes 一 no，各自汇到 end）

```json
{
  "name": "ifelse-demo",
  "config": {
    "variables": { "mode": "fast" },
    "nodes": [
      { "id": "start_1", "type": "start", "layout": { "x": 40, "y": 160 } },
      { "id": "if_1", "type": "ifElse", "title": "判断", "config": { "condition": "{{mode}} == \"fast\"" }, "layout": { "x": 300, "y": 160 } },
      { "id": "s_fast", "type": "shell", "config": { "script": "echo fast" }, "layout": { "x": 560, "y": 80 } },
      { "id": "s_slow", "type": "shell", "config": { "script": "echo slow" }, "layout": { "x": 560, "y": 240 } },
      { "id": "end_1", "type": "end", "layout": { "x": 820, "y": 160 } }
    ],
    "edges": [
      { "id": "e1", "sourceNodeId": "start_1", "targetNodeId": "if_1", "sourcePort": "default" },
      { "id": "e2", "sourceNodeId": "if_1", "targetNodeId": "s_fast", "sourcePort": "yes" },
      { "id": "e3", "sourceNodeId": "if_1", "targetNodeId": "s_slow", "sourcePort": "no" },
      { "id": "e4", "sourceNodeId": "s_fast", "targetNodeId": "end_1", "sourcePort": "default" },
      { "id": "e5", "sourceNodeId": "s_slow", "targetNodeId": "end_1", "sourcePort": "default" }
    ]
  }
}
```

### 8.4 循环：loop 子图（固定 3 次）

```json
{
  "name": "loop-demo",
  "config": {
    "nodes": [
      { "id": "start_1", "type": "start", "layout": { "x": 40, "y": 160 } },
      { "id": "loop_1", "type": "loop", "title": "重复3次", "config": { "loopMode": "fixed", "fixedCount": 3, "maxIterations": 10 }, "layout": { "x": 300, "y": 40, "width": 820, "height": 360 } },
      { "id": "loop_start", "type": "start", "parentId": "loop_1", "layout": { "x": 0, "y": 167 } },
      { "id": "loop_body", "type": "shell", "parentId": "loop_1", "config": { "script": "echo round $SOPHIA_LOOP_INDEX" }, "layout": { "x": 140, "y": 134 } },
      { "id": "loop_end", "type": "end", "parentId": "loop_1", "layout": { "x": 758, "y": 167 } },
      { "id": "end_1", "type": "end", "layout": { "x": 1180, "y": 160 } }
    ],
    "edges": [
      { "id": "e1", "sourceNodeId": "start_1", "targetNodeId": "loop_1", "sourcePort": "default" },
      { "id": "e2", "sourceNodeId": "loop_1", "targetNodeId": "end_1", "sourcePort": "default" },
      { "id": "e3", "sourceNodeId": "loop_start", "targetNodeId": "loop_body", "sourcePort": "default" },
      { "id": "e4", "sourceNodeId": "loop_body", "targetNodeId": "loop_end", "sourcePort": "default" }
    ]
  }
}
```
> 主图边（e1/e2）连的是 loop **容器** `loop_1`；子图三节点 `parentId` 都是 `"loop_1"`，子图边（e3/e4）只在子图内部。until 模式则改 `loopMode:"until"` + `untilCondition:"{{done}} == \"true\""`。

## 9. 避坑清单

1. **纯 start→end**：没有业务节点 → 报错（进度分母为 0）。
2. **端口错配**：ifElse 出边用了 `default` 或缺一条；普通节点出边用了 `yes`/`no`。
3. **非法环**：两个业务节点互连成环（没用 loop 容器）。
4. **跨容器边**：主图节点直连 loop 子图内部，或子图内连到外部。
5. **loop 子图缺入口/出口**：没有 loop 内 start、或没有 loop 内 end、或有多个入口 start。
6. **parentId 指向非 loop 节点**（或不存在/自指）。
7. **首个 AI 提供商用 inherit**：从 start 出发遇到的第一个 prompt/clarify 不能 inherit（没有上游会话）。
8. **新节点创建会话时缺少 agentId**。
9. **保留变量名**：声明了 `_xxx` 或 `QUARTET_xxx`。
10. **并行节点声明同名输出变量**（如 diamond 两条并行分支都写 `x`）。
11. **悬空节点**：某业务节点没入边或没出边，或从 start 不可达，或到不了任何 end。
12. **clarify 放进了 loop 子图**（parentId 非空）。
13. **条件语法错**：用了 `&&`/`and`、裸变量当条件、字符串用单引号、数字比较踩字典序坑。
14. **loop 缺 loopMode / until 缺 untilCondition / fixedCount 为负 / maxIterations > 1000**。
15. **重复的节点 id 或边 id**。
16. **新建 workflow 没写 layout，或多个节点 layout 坐标相同**：前端打开后会堆在一起；按 §4 分层排布。

> 使用 `sophia-cli workflow validate --config-file config.json` 查看带定位的校验错误。
