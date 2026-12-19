# 提示词格式、采样与解析兜底

> **TL;DR（分层速读）**
> - 本文档覆盖 RWKV 字节级提示词拼装、`Assistant:` 无空格生成点、停止符与 `agent-fast` 采样，以及输出解析与强制收尾的完整兜底链。
> - 改任何会影响提示词字节的内容（如 `src/core/dsh-prompt.ts`、`prompt.ts`、`tools.ts`），都必须同步重采训练数据并对齐评测 commit。
> - 协议标签说明统一用 `<思考开始>`/`<思考结束>`、`<工具调用开始>`/`<工具调用结束>`、`<工具结果开始>`/`<工具结果结束>` 表示。

---

## 1. 字节级提示词格式

### System 块构成（约 1331 token）

RWKV 看到的 `System:` 块由三部分组成（按 `rwkv-tokenizer-go` 计数，因模型名与 `bash` 参数不同略有浮动）：

| 部分 | 内容 | token |
|---|---|---|
| 固定系统头 | 插件内嵌的 11 段 RWKV 提示词 | 336 |
| 动作协议 | 怎样调用工具、怎样直接回答 | 约 164 |
| 工具清单 | 8 个工具的名字、描述、压平参数 | 831 |
| **合计** | | **1331** |

- **固定系统头**：直接固定在 [src/core/dsh-prompt.ts](../src/core/dsh-prompt.ts) 的 `RWKV_SYSTEM_HEAD_TEMPLATE` 中（仅 `{{model}}` 按配置模型 id 替换）：DeepSeek Harness 身份句、persona（`You are a coding agent powered by …`）、`@` 路径说明、`bash` 的 exit code、`read`、`write`、`edit`（读后再改）、`glob`、`grep`、`web_search`、`web_fetch`。内置工具的描述与压平参数同样固定在 `PINNED_DSH_TOOL_TEXT`。使用 DSH 工具名的主对话不读取 DSH 原生 system prompt，DSH 升级或措辞/工具 schema 变化不影响 RWKV 提示词；要改这份文本必须按三边一致原则重生训练数据并对齐评测 commit。
- **`dshSystemSections` 仅用于历史兼容**：旧 trace 记录的是 DSH 原始 system prompt，导出历史数据时仍用它按段首匹配裁掉未挂载的 10 段（`apply_patch`、`job`、`goal`、`schedule`、`workflow`、subagent 两段、`present`、DSH checkout、Web GUI）；新主对话使用固定系统头。
- **辅助请求**由 [src/auxiliary.ts](../src/auxiliary.ts) 单独处理。以下 Agent 协议只适用于未设置 `purpose` 的主对话。
- **动作协议**（`src/core/prompt.ts`）：要求每步只输出一个 `<工具调用开始>{"name":"TOOL_NAME","arguments":{...}}<工具调用结束>`，否则直接用普通文本回答；禁止混写解释与工具调用、禁止 Markdown 代码围栏与角色标签、禁止编造文件内容，并在 `<思考结束>` 后紧接动作。
- **`promptJSON` 不转义 `< > &`**：Go 端曾将 `< > &` 转义为 `\u003c` 等导致代码/HTML 翻倍并触发复读，插件仅转义 `U+2028`/`U+2029`。

### 运行时上下文、工具清单与日期行

- **运行时上下文 5 留 2**（约 64 token，作为用户消息后的附注）：仅保留 `working-directory:current`和 `sandbox:policy`；删去 `approval:policy`、`harness:source`、`app:web-surface`。额外约束可写在设置的 `taskContract` 中，附于 System 块末尾。
- **8 个基础工具**（`bash`、`read`、`write`、`edit`/`edit_lines`、`glob`、`grep`、`web_search`、`web_fetch`；开启 `worklist` 时追加 `todo_plan`/`todo_update`）：参数不走完整 JSON Schema，而是压平成一行占位说明（如 `{"file_path":"Path to read, …","offset":"optional number"}`）。`bash` 在 Windows 预设中禁用。
- **未挂载的 Standard 能力**：`AGENTS.md`（`agent-instructions`）、`time-context`、`apply_patch`、`read_image`、后台 `job`、`schedule`、`goal`、`skill`、`plan`、`ask_user_question`、`subagent`/`workflow`、`present`、插件管理与 DSH 内置压缩。
- **当前日期行**（`currentDate`，设置默认开）：System 块末尾写 `Current date: YYYY-MM-DD (Zone, UTC+XX:XX).`，天级变化不破前缀缓存；开启时 `time-context` 不进历史，关闭时以 `Current time: <时间戳>.` 备注出现。`headless` 默认关闭（可传 `--current-date` 打开）以与训练数据对齐。

### `Assistant:` 无空格铁律与历史思考

- **生成点绝不带尾随空格**：提示词末尾必须以 `Assistant: <思考开始`（或关闭思考时 `Assistant:` 无空格）收尾；带空格会破坏 RWKV 分词边界，导致总分大幅下跌与英文题误答成中文。
- **历史思考（`historyEmptyThink`）**：默认开启（`historyEmptyThink: true`，定义见 `src/core/agent.ts`），历史 assistant 调用仅保留空 `<思考开始><思考结束>` 以对齐训练格式并节省上下文；如需保留历史完整思考，可在设置中切换为「完整思考」（`historyEmptyThink: false`）；另有 `thinking: 'empty'`（假思考 / 物理 0 思考）模式可选。
- **调用后提醒（`postToolReminderMode`）**：控制当前用户轮每条工具结果后的提醒注入，历史已完成轮次始终不保留；共三档取值：
  - `'current_turn'`（默认）：与现行行为 100% 字节一致，当前轮成功结果追加 `POST_TOOL_OK` 提醒（证据够了就回答、别重复成功调用），失败结果追加 `toolFailureReminder` 报错纠偏；
  - `'failure_only'`：当前轮成功工具结果不追加 `POST_TOOL_OK` 提醒，仅工具报错时保留 `toolFailureReminder`；
  - `'none'`：`transcriptEntries()` 中成功与失败均不追加每步工具后提醒（不影响 `guards` 的格式重问与重复调用拦截，用于单变量消融）。

---

## 2. 采样参数、停止符与生成中保护

### `agent-fast` 采样与后端扩展

默认值定义于 [src/core/defaults.ts](../src/core/defaults.ts)：

- **`agent-fast` 预设**：`temperature: 0.35`、`topK: 65536`、`topP: 0.85`、`presencePenalty: 0.5`、`frequencyPenalty: 0.2`、`penaltyDecay: 0.996`。DSH 界面只能覆盖温度，其余参数由插件控制。
- **停止符**：插件统一管理停止符（DSH 侧传 `stop` 会报错），以 `<工具调用结束>` 及角色边界为停机信号。
- **state / adapter**：`rwkv_lightning` 支持上传初始 state（`stateId`）和请求级 `adapterId`，存于服务临时目录（重启需重传）。注意部分老版服务曾忽略 `adapter_id` 回退基模，对照实验前务必先确认生效。

### 生成中保护（3 项）

1. **复读截断（`loopGuard`，默认开）**：客户端检测到同段文本反复复读时提前掐断生成。
2. **思考中引用了停止符**：模型还在思考块内提及了 `<工具调用结束>` 停止符时，插件把标签补回并续写，最多续 4 次。
3. **思考写满 token 上限**：在断开处替模型补上 `<思考结束>`，再给 `1024` token 输出动作，避免整轮重问重演长思考。

---

## 3. 输出解析、工具检查与强制收尾

### 输出解析与 `recover-preamble`（11 条容错）

由 [src/core/parse.ts](../src/core/parse.ts) 负责修复常见格式偏差，修不好的分成五类交由重问：**思考没闭合、超长、JSON 解析不了、结构不对、空输出**。

1. **`recover-preamble`（先说话再调用）**：一句话 + 换行 + 末尾单个完整调用时，剥离前置废话（引用示例、多调用、代码块内均不触发）。
2. **OpenAI 外壳**：拆掉 `{"type":"function","function":{...}}` 外壳。
3. **多余 `}`**：去掉完整 JSON 对象末尾多出的右括号。
4. **单元素数组**：拆开 `[{...}]`。
5. **字段名写错**：`tool`/`cmd`/`function` → `name`；`args`/`parameters`/`input` → `arguments`；无 `arguments` 时其余顶层字段归入参数。
6. **字符串化参数**：`arguments` 为 JSON 字符串时再解析一层。
7. **只写了路径**：`{"path":...}` 无工具名，或工具名为 `reader`/`file_reader` 时，按读文件处理。
8. **外层多包一层**：剥离外层的 `<工具结果开始>` / 复数调用标签。
9. **自闭合标签**：识别 `<read_file path="a.txt"/>` 写法。
10. **清理最终回答**：剔除残留思考块、未停住写出的 `User:` 等角色标签，以及 `✿` 之后的内容。
11. **纯花括号 JSON 不算调用**：未带 `<工具调用开始>` 的 JSON 视作普通回答，确保用户索要 JSON 时正常返回。

### 工具调用检查（`gateToolCall`）

调用交给 DSH 前，由 [src/core/agent.ts](../src/core/agent.ts) 执行 7 项检查：

1. **工具名纠正**：精确 → 忽略大小写 → 别名（`str_replace` → `edit`、`shell` → `bash`、`ls` → `glob`）与训练名（`read_file`/`write_file`/`edit_file`/`list_files`/`search_text`）自动映射；未知工具回传失败提示。
2. **参数名纠正**：`path` → `file_path`、`old_text` → `old_string`、`query` → `pattern`、`start_line`/`end_line` → `offset`/`limit`；`web_search` 单串包成 `queries` 数组；`bash` 缺 `description` 时取命令首行补齐。
3. **数值宽松**：`"5"` → `5`、`"true"` → `true`、`"6,412"` 去千分位；结构不符原样交工具报错。
4. **重复成功调用**：参数排序后与本轮已成功调用完全一致时拦截；发生成功写操作（`edit_lines`/`edit`/`write` 或写文件类 `bash` 如重定向、`sed -i`、`tee`、`mv/cp/rm`、`git apply`、`pip install`）后重置计数。首次拦截给重试提示，第二次强制收尾。
5. **重复失败调用**：与此前失败调用相同且期间无新成功结果时，直接强制收尾。
6. **连续失败封禁**：同一工具连续失败 `2` 次（`maxConsecutiveFailures`）后拒绝再调，建议换工具或直接作答（`read` 失败会提示先 `glob`/`grep`）。
7. **拦截上限**：单次请求内被拦超过 `3` 次，强制收尾。

插件按原路径调用文件工具，包括读取 DSH 临时文件。即使开启 `outputRepairs`，插件也不会根据工作目录、同名文件或系统临时目录重定向目标。旧轨迹中的 `path_repaired` 标记仍可查看。

### 格式重问与强制收尾（5 层保底）

- **格式重问（`protocolRetries=2`）**：按「思考没闭合 / 超长 / 其他」附纠正提示最多重问 2 次；用完后若本轮已调过工具则强制收尾，否则直接给兜底总结。
- **强制收尾触发条件**：达到 `maxSteps=30`、第二次重复调用、调用 `no_tool` 却无文本、重问或拦截超限。
- **5 层保底**：撤掉工具后依次尝试：① 直接要回答 → ② 强制用 Markdown 作答且禁调工具 → ③ 关思考时预填中文开头（`根据上面的工具结果，`）续写 → ④ 捞取工具调用前非计划性正文（salvage）→ ⑤ 插件生成不编造事实的调用汇总与建议。（若因格式问题进入收尾，模型偶发给出的合法调用仍会执行。）

---

## 4. 兜底开关与轨迹排查

### 双开关测模型原样能力

设置 → RWKV Agent → 开发者中默认开启两个开关（**提示词拼装、`maxSteps`、未知工具失败、`loopGuard`、`toolNames: trained` 映射均不受开关影响**）：

| 开关 | 覆盖范围 | 关闭后行为 |
|---|---|---|
| **修正模型输出**（`outputRepairs`） | 格式修复、工具/参数名与数值宽松、DSH 参数修复（`glob` 补 pattern、`read` offset 0→1 等） | 仅认标准 `<工具调用开始>{"name":…,"arguments":{…}}<工具调用结束>` 与精确工具名，其余直接报格式错误或未知工具 |
| **插件修复**（`guards`） | 思考写满补闭合、重复拦截、连续失败封禁、格式重问、收尾重问/预填/salvage/兜底总结 | 解析不了的原样作为回答交 DSH（`via: raw`），不重问不拦截 |

### 原始合格率与轨迹排查

- **视图差异**：DSH 界面显示的是修复后调用与未裁剪全文；要看 RWKV 实际收到的文本与每次重问，请点对话视图的**「RWKV」标签页**（紫色=原样可用，橙色=触发兜底，红色=原样输出或被拒；右侧面板分「概述 / 原始输出 / 提示词」）。
- **落盘与统计**：默认开启 `recordTraces`，写入 `~/.dsh/sessions/<工作区>/<会话id>/rwkv-trace.jsonl`（可用 `traceDir` 改目录；关掉后仅存内存，上限 100 会话 / 约 1 亿字符）。每次生成记录 `prompt`、`output`、`action`、`outcome`、`repairs`，请求结束追加 `stage: "step"`。命令行汇总：

```bash
node scripts/trace-stats.ts ~/.dsh/sessions/*/*/rwkv-trace.jsonl
```

- **导出 JSONL 字段**：每行含 `records`（含重问与附带请求）、`text`（末次生成完整文本，按设置保留或清空历史思考）、`textWithThinks`（回填历史真实思考版本，记录完整时生成）、`stats`（兜底统计）。


## DSH 辅助请求

适配器在构造 Agent 工具目录和折叠历史之前，按 `purpose` 分流。DSH 0.2.2-rc.3 有前三类，本地 DSH `39163dd30f` 还提供时间线报告。具体是否调用取决于宿主配置，插件的 headless 脚本默认禁用标题生成。

| 请求 | 宿主需要的内容 | 插件处理 |
|---|---|---|
| `session-title` | 标题文本 | 保留语言及格式要求，按标题预算生成 |
| `compaction` | 会话摘要 | 保留历史文本、工具调用和结果及末尾摘要指令。随请求附带的工具定义不开放执行 |
| `auto-review` | 单个 JSON 文本块 | 保留审查策略及零温度。由宿主校验，不修补决策，不写插件轨迹 |
| `timeline-report` | 结构化时间线 | 支持会话快照和子报告汇总，格式重试由宿主控制 |

每次调用先放置 `options.system` 和生效中的系统段，再按顺序渲染消息。沿用 RWKV 对话分隔和空行清理，省略历史推理，附件用占位符。无固定 Agent 头、工具选择提示、任务合同或强制思考前缀。新用途默认也只返回文本，若未来宿主需要可执行工具须另行适配。

每次只发一个推理请求，生成上限取宿主 `maxTokens` 与插件 `answerMaxTokens` 的较小值，宿主未指定时用后者。推理与正文共用预算。生成完成后去掉开头的思考块，正文作为单个文本块返回。截断返回 `max-tokens`，取消返回 `aborted`，不追加续写、协议重试或兜底回答。主对话的分阶段预算保持原样。

会话 ID 用于路由和区分轨迹。辅助调用不读写 Relay 卡片、防盲改列表、编辑失败记录或主对话实时面板，不执行 Auto-fold。长摘要须由宿主提供适合模型窗口的输入，插件不自行裁掉历史。
