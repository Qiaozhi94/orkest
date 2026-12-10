# ADR-0009：执行器适配层与运行时

> **证据指针说明（2026-09-20，F002 T109）**：本文中作为证据引用的 `spikes/executor-codex/`、
> `spikes/executor-claude/` 与 `spikes/first-response/` 的**测量代码已退役删除**（结论已由
> `packages/executor-codex` / `packages/executor-claude-code` / `packages/executor-shared`
> 与 `tests/smoke/*.test.ts` 承载，退役台账见 `spikes/README.md`）。这里记录的实测事实不变，
> 代码本身在 git 历史里；`spikes/first-response/out/` 的基线报告仍在原处。


日期：2026-09-17
状态：Accepted
修订：2026-09-17（F001 T015/T016 与 T018/T019 实测）、2026-09-19（v0.1 执行器扩容与 R-001 实测）、2026-09-19（F001 T033/T038 额度恢复后补测），见文末各「修订记录」
关联规格：`docs/orkest-prd.md` §4.6；修订 ADR-0001

## 背景

ADR-0001 原本决定“执行层完全复用 dsh，不自建 adapter”，执行经 `ctx.subagents`。核对 dsh `0.1.6-alpha.1` 后发现：

- `subagent-codex` 与 `subagent-claude-code` 每次运行都新建进程、线程和轮次，不支持续接、恢复、进度流和会话持久化；只返回最终文本；不支持 `agentOptions`（每次派工选模型与深度）和结构化输出；没有人工审批通道。
- dsh 子 agent 必须挂在一个活跃的进程内父 Agent 之下。

Room 需要的恰好是续接、流式事件、工具折叠与轨迹、按次选模型、审批和中断。dsh 现有子 agent 满足不了。

参考实现 Multica 用每台机器一个 daemon 检测本机 CLI 并注册运行时；统一接口为 `Backend.Execute(prompt, opts) → Session`，输出统一消息流；Claude 使用 `claude -p --output-format stream-json --input-format stream-json --resume`，Codex 使用 `codex app-server --listen stdio://`；认证依赖 CLI 自身登录，额外 API key 通过环境变量注入。

本机 codex 0.154.0 的 app-server 协议提供 `account/login/start`（apiKey、chatgpt、设备码等）、`account/rateLimits/read`、`thread/start|resume|fork`、`turn/start|steer|interrupt`、流式 `item/*` 事件与审批请求。

## 决策

### 1. 两个维度：适配器 × 运行时

```text
Orkest 宿主（dsh 进程）
  Room / Dispatch ──▶ 执行器（适配器）──▶ 运行时 runner ──▶ 本机 CLI
```

- **适配器**按协议族实现：v0.1 为 **四个执行器、四个协议族**——Codex（app-server）、Claude Code（stream-json）、OpenCode（ACP，`opencode acp` 原生提供）、zcode（**自有 app-server**，R-001 实测确认，见文末「修订记录（R-001 实测）」）。dsh 原生 agent 作为兜底执行器（**F041 修订**：改为 Core 内置的 dsh 原生成员执行器，dsh ACP 子进程，见文末「修订记录（F041）」）。协议族的收敛方向见本节末「协议收敛观察点」。
- **运行时**是执行发生的机器。v0.1 只有本机 runner，可以运行在宿主进程内；接口按可远程设计：纯消息流、可序列化，不共享内存对象。以后增加远程 runner 即支持多机。
- 适配器通过 Core 的 `executor` 贡献点注册，声明能力：续接、流式事件、审批、按次选模型与深度、恢复、结构化输出、排队、引导、停止、额度读取。
- adapter 内部如何拆解子 agent 由 adapter 自己决定。

### 2. 修订 ADR-0001 的分工

- 执行器适配层由 Orkest 自己实现（参考 Multica 与 PersonaHub 的设计，不直接迁移代码）。
- dsh 提供宿主：插件运行时、应用框架、设置、存储、会话渲染组件、兜底 agent。
- 仍不自建模型接入与 agent loop；Codex、Claude Code 的推理与工具由其 CLI 提供。

### 3. 执行过程的呈现：已定稿为路径①

用户希望 Codex / Claude Code 的执行过程使用 dsh 的对话与轨迹样式。曾按以下三条顺序验证，第一条可行者定稿；**F001 T018 / T019 实测后定稿为路径①，路径②③ 不再需要**（见文末修订记录）：

1. **自定义 dsh Agent**：执行器实现 dsh `Agent` 接口，把统一消息流写成 dsh session 事件，直接复用 dsh 对话、工具、轨迹与审批组件。需验证：dsh 进程内只能注册一个 agent 工厂，恢复会话要经过它（可能需要以 patch 替换为按会话分发的工厂）；事件映射的保真度；session 格式随 alpha 变化的风险。
2. **只借用渲染组件**：执行记录由 Orkest 保存，转换后交给 dsh 对话组件渲染。
3. **仿照 dsh 样式自行实现**。

### 4. 认证

- API key：由 Orkest 注入（环境变量，或 Codex 的 `account/login/start` apiKey 方式）。
- OAuth：用户在终端用 CLI 自己登录，Orkest 只检测登录状态，并在运行时 · adapter 页显示状态与终端命令。**F046 修订**：codex 与 Claude Code 可经「在终端登录」打开 dsh 自带终端并预填登录命令（不自动回车），仍不代登录、不经手凭据，见文末「修订记录（F046）」。
- Codex 额度通过 `account/rateLimits/read` 读取并展示。
- 界面上 Claude Code 显示为 “Claude Code”。
- **凭据纪律**：Orkest 及其测试**不复制** CLI 的凭据文件。真实 CLI 冒烟测试直接使用本机 CLI 自己的 home（只读，不改配置、不改登录态）；需要与用户登录态隔离时改用 API key 注入，而不是复制 `auth.json`。理由：复制 refresh token 必然承担服务端轮换风险——隔离副本触发一次刷新就会让用户本机的旧 token 失效（F001 检视 E-01 → E-22 → E-24 连续三轮未修净，根因是复制本身）。

### 5. 运行中交互

- **停止**：只提供停止按钮（Codex `turn/interrupt`；Claude 结束当前运行）。
- **追加消息**：同时支持“排队”（当前轮结束后处理）与“引导”（插入当前轮）。开关放在“运行时 · adapter”配置里，因为它直接作用于该 adapter；adapter 不支持某种方式时置灰并说明。**→ 已被实测修正：两个 adapter 都没有原生「排队」**（Codex 仅引导；Claude 为同一轮内注入）。**v0.1 只提供「引导」，「排队」在 UI 与能力声明中置灰**，能力声明把两者拆成 `steer_followup` / `queue_followup` 分别置位（system-design §4.1）。排队语义**不在 adapter 层实现**：dsh 自己的提交路径就在 Agent 层区分二者（`mode === 'steer'` → `agent.steer()`，否则 `agent.followup()`，镜像 `packages/api/session-controller/src/commands.ts:360-361`），而 `followup` 的语义是“另起一轮”。将来若要做排队，落点是 **Dispatch 层**——新建一个 pending Dispatch，在当前 ExecutionRef 结算后自动提交，仍走同一条校验与记录路径；在 adapter 里缓存消息等于在 Core 之外造第二套轮次调度。见「修订记录」1 与「修订记录（F001 检视 E-03）」。
- **审批**：执行器必须把审批请求转交给用户（Codex 的 `requestApproval` 类事件；Claude 的转交方式需验证），任务进入“等待权限”状态。**→ Claude 转交方式已实测（`--permission-prompt-tool stdio` + `can_use_tool`），见「修订记录」2。** 另有两条补充：① 审批请求除转交给用户外，**必须同时产生 Core 的 `AttentionItem`「等待权限」**——Attention 是 Task 级、跨 Room 的“谁在等我”入口，只靠执行器会话内的弹窗，用户在任务工作面看不到自己被挡住；② claude 的审批会被**用户本机** `~/.claude/settings.json` 的 `permissions.allow` 命中的工具直接放行（`can_use_tool` 永不出现），即本机配置会静默改变 Orkest 的审批行为，必须在“运行时 · adapter”页显式展示当前 allow 列表的影响。

### 6. v0.1 必须用真实 CLI 跑通

契约与行为以真实 CLI 验证：启动、流式、续接、停止、追加消息、审批、恢复与首响基线。每个版本记录验证过的 CLI 版本，升级 CLI 前先跑冒烟测试。

## 备选方案

- **方案 A：使用 dsh `subagent-codex` / `subagent-claude-code`。** 只支持一次性运行，满足不了 Room。不采用。
- **方案 B：使用 Claude Agent SDK。** 能力完整，但与“调用本机已安装 CLI、按协议族统一适配、可远程 runner”的结构不一致。暂不采用。
- **方案 C（采纳）：自建按协议族的适配器，调用本机 CLI，运行时独立成维度。**
- **方案 D：把 CLI 注册为 dsh 的模型提供方（CLI-as-provider），成员执行即原生 dsh 会话。** 生态已有实现（`dsh-plugin-codex`、`dsh-oh-my-claude`，见 `docs/research/2026-09-17-dsh-plugin-survey.md` §2.1、§5.1），工作量小一个数量级，dsh 的呈现、审批与会话级生态插件都能直接复用。**评估后不采纳**（2026-09-18）：① 它叠了两层 agent loop——dsh loop 驱动的“模型”内部还会自己跑工具循环，上下文由 dsh 拼一层、CLI 内部再拼一层，纪律四（上下文有来源）与“验证模式只给结果”因此不可证，而验证独立性是 Evidence/Acceptance 的全部价值；② 它的主要收益在路径①下已经拿到——Orkest 写入的就是 dsh session，Chat / Trajectory 与会话级插件照常可用（F001 T018 实测，0 次模型调用）。两个插件改为**协议映射与边界处理的参考实现**（MIT，可读不可照抄——F001 已踩过“照抄 Multica 但漏 `--permission-prompt-tool stdio` 导致审批静默失效”），`dsh-loop-engine` 的按会话分发工厂做法作为第 3 节恢复语义的退路参考。

## 后果

- 正面：Room 所需的续接、流式、审批、停止与追加消息都能实现；多机只需增加远程 runner。
- 正面：Orkest 不承担模型接入，新 CLI 只需一个适配器，同协议族的 CLI 可以共用。
- 负面：适配器工作量大。Multica 仅 Codex 后端就有约 4000 行，大部分是握手超时、首轮无响应、打断延迟、WSL、进程树清理与恢复回退等边界处理。
- 负面：CLI 协议随版本变化，需要维护兼容矩阵与冒烟测试。
- 后续行动：宿主可行性验证（F001）覆盖第 3 节的呈现路径、真实 CLI 最小闭环与首响基线；架构文档增加执行器与运行时层。

## 修订记录（F001 T015 / T016 实测，2026-09-17）

实测环境：codex `0.154.0`、claude `2.1.274`、dsh `0.1.6-alpha.1`。证据见
`docs/features/0.1/F001-plugin-pipeline-validation/design.md` §0「执行器协议实测修正」与 `spikes/executor-*/`。

1. **「追加消息」的两种方式在两个 adapter 上各只有一种，v0.1 无法提供「排队 / 引导」二选一开关。**
   - Codex `0.154.0` 无任何客户端入队方法：活动轮次中发 `turn/start` 只返回当前 turn id，不产生第二个 `turn/started`，也不发 `thread/queue/changed`（该通知没有对应的请求方法）。**Codex 只有「引导」（`turn/steer`，必须带 `expectedTurnId`）。**
   - Claude 的追加 = **同一轮内注入（引导型）**：追加消息在工具边界并入当前轮，模型在同一个 `result` 内一并作答。**本项已被「修订记录（F001 检视 E-03）」更正**——原记「排队：当前工具调用完成之后才送达，并构成第二轮」的判据 `num_turns=2` 不成立（一轮只要调用过工具，`num_turns` 本来就是 2）。
   - 影响：v0.1 的 UI 不得承诺两种方式并存。adapter 能力声明须把「排队」「引导」拆成两项分别置位，不支持的置灰并说明。
   - 「排队」在两个 adapter 上都没有原生支持；若 v0.1 确需，属于**待设计**（须由 Orkest 侧自行实现排队语义），不是对 CLI 的调用问题。

2. **Claude 审批转交的启用条件是显式参数，缺省下静默失效。**
   - 必须 `--permission-mode default --permission-prompt-tool stdio` 并完成 `initialize` 握手；否则 CLI 直接自动拒绝（`system:permission_denied`，日志为 “no approval surface”），**不报错、也不提示**。
   - 转交形状：CLI → 宿主 反向 `control_request{subtype:"can_use_tool", tool_name, input, tool_use_id}`；宿主以 `control_response{behavior:"allow"|"deny", updatedInput}` 应答。
   - 影响：adapter 必须显式传参并处理该反向请求，否则「审批转交」会表现为“工具莫名被拒”。参考实现 Multica 未传该参数，其 `control_request` 处理对内置工具实际处于休眠——不可照抄。

3. **Claude 停止方式确定**：宿主发 `control_request{subtype:"interrupt"}` → `control_response{subtype:"success", response:{still_queued:[]}}` → `result{terminal_reason:"aborted_streaming"}`。

4. **Codex 首次交互必须先握手**：`initialize`（`clientInfo` + `capabilities.experimentalApi`）后发 `initialized` 通知；`turn/start.input` 为 `UserInput[]`，文本项须带 `text_elements`；错误分类在 `error.codexErrorInfo`。

5. ~~**未闭合项**：Codex 的**审批转交端到端**与**真实文本 / 思考流式**尚未验证——本机 codex 账号周额度耗尽（`secondary.usedPercent = 100`，2026-09-19 17:41 HKT 恢复，另有 1 个可用重置额度），协议层（方法存在性、应答形状）已实测成立。~~ **已闭合（2026-09-19，T033 补测）**：审批转交与真实文本流式均实测成立，见文末「修订记录（F001 T033 / T038 补测，2026-09-19）」。第 6 节口径下 Codex 的「审批」自本日起视为已验证。

## 修订记录（F001 T018 / T019 实测，2026-09-17）

实测环境：dsh `0.1.6-alpha.1`（全局安装，源码镜像 `0d1f50007f`），自建 profile
`orkest-f001-render`（端口 18142/18143/18144）。证据见 `spikes/render-agent/`
（`evidence/*.png`、`tests/render-agent.test.ts`、三组 `patches/*.yml` 的启动日志）。

1. **第 3 节路径①成立：自定义 dsh Agent 可直接复用 dsh 的对话与轨迹组件。**
   - 插件用 `ctx.agents.register(agent)` 注册一个已构造的脚本 Agent
     （`packages/core/agent/src/index.ts:434`；`enter()` 要求
     `agent.id === agent.session.id`，同文件 456–464）。Agent 只需结构性满足
     `{ id, session, status, ctx }`，把统一 `ExecutorEvent` 翻译成 `user/message`、
     `turn/start|end`、`step/start|end`、`assistant/message`（text/reasoning 块）、
     `tool/call`、`tool/result` 写入 session。
   - 因为 agent 是**活跃**的，`session-controller` 的 `resolveAgent` 直接命中
     `liveAgent`（`packages/api/session-controller/src/agent.ts:187–192`、392–398），
     会话按 live 被列出（`packages/session-query/session-query/src/corpus.ts:61–80`）。
     浏览器打开后：Chat 显示用户提示、assistant 文本、可展开的「1 tool call」与
     「1 turns 1 steps」；Trajectory 显示 `bash {"command":"ls -1"} → package.json
     src README.md`、USER、ASSISTANT 行。全程 **0 次模型调用**。
   - 证据：`spikes/render-agent/evidence/path1-chat-tool.png`、`path1-trajectory.png`；
     启动日志 `[orkest] render-agent: registered scripted agent
     "orkest-render-agent-session" (9 session events, 0 model calls)`。

2. **重启恢复：持久化会话能恢复，但恢复出的 driver 是 stock 工厂的
   `ReactLoopAgent`；要让脚本执行器继续驱动，必须替换 agent 工厂，且只能用 patch 覆盖。**
   （**本项已被文末「修订记录（D-02 / D-06 源码复核）」更正**：该结论只适用于让 dsh 自己发起
   resume 的情形；Orkest 主动注册活跃 agent 可以绕过工厂槽。）
   - 无 patch：显式落盘（`ctx.sessionPersistence.create` + `handle.append`——
     注意后端只在写句柄绑定后路由 live 事件，见
     `packages/session/session-persistence-jsonl/src/storage.ts:274–316`、534–539），
     重启后打开该会话，observer 记录
     `agent/created source=resume id=orkest-render-agent-session class=ReactLoopAgent`。
     **历史照常呈现**（`evidence/t019-restart-default-factory.png`），但 driver 不是脚本
     执行器；本机 codex 额度未恢复时，任何后续轮次都会直接需要模型路由。
   - 有 patch：`patches/t019-factory.yml` 以 `disabled: true` 关掉 `agent-loop` 行、
     插入替换工厂行；重启后同一会话恢复为
     `[orkest] render-agent factory: resume "orkest-render-agent-session" -> ScriptedAgent`。
     **区分两种情形的证据是这行启动日志，不是截图**：两种情形呈现的是同一份会话内容，
     帧逐字节相同（`evidence/t019-restart-default-factory.png` 两处共用），截图无法区分
     driver。
   - 机制约束（源码）：`AgentRegistry.setFactory` 对第二个工厂直接抛错
     `an agent factory is already registered`（`packages/core/agent/src/index.ts:355–364`），
     `create`/`resume` 都只经该槽（同文件 388–413）；`AgentLoop` 构造时
     `ctx.effect(() => ctx.agents.setFactory(this), …)`
     （`packages/core/agent-loop/src/index.ts:419`），而 `dsh-base` 默认挂载该行
     （`@deepseek-ai/dsh-base/cordis.patch.yml:490–491`）。patch 只支持 id 定位的
     `disabled` / `name` / `config` / `inject` / `insert`，**没有 `remove`**；因此替换
     只能「关旧行 + 插新行」。
   - 附加约束：`agent-loop` 不只是工厂提供者，它还注册 `turnBoundary` session 投影
     （`packages/core/agent-loop/src/index.ts:55–93`、415）。关闭它需评估读取该投影的
     host 行（`agent-presets` `src/index.ts:743`、`session-title` `src/index.ts:545`、
     `tool-present` `src/index.ts:77`）。替换工厂若进入生产，应把该投影一并迁到新行，
     或保留 `agent-loop` 的非工厂职责。
   - 结论：路径①成立，但**恢复语义必须在 v0.1 显式设计**——若要求执行器在重启后仍驱动
     会话，agent 工厂应由 Orkest 的 adapter 工厂占用而非复用 `dsh-agent-loop`，并接管其
     非工厂贡献（至少 `turnBoundary`）。

3. **路径①的保真度边界（本次未覆盖）**：`ExecutorEvent.approval_request` 未映射到 dsh
   审批 UI——dsh 的审批是活跃控制通道上的反向请求，不是 session 事件，其映射与第 5 节
   「审批」联动，属执行器 Feature。另：Orkest `main` 面板当前是占位（F001 T011），
   session 在 Orkest 面板内的绑定渲染未验证，留待工作面 Feature；本次验证的是 dsh 自己
   的 Chat / Trajectory 呈现（即路径①复用组件的那部分）。**（已由 F009 T032 验证成立，见
   文末「修订记录（F009 T032 实测，2026-09-26）」。）**

## 修订记录（F001 检视 E-03，2026-09-18）

**更正「修订记录 1」中 Claude 的追加语义。** 原结论「Claude 的追加 = 排队：追加消息在当前工具调用完成之后才送达，并构成第二轮」与实测日志相反：追加消息是在**工具边界被并入当前轮**，模型在**同一个 `result`** 里同时回答了原指令与追加消息，只产生一个 `turn_completed`。

原判据 `num_turns=2` 不成立——一轮只要调用过工具，`num_turns` 本来就是 2，不能作为「新起一轮」的证据。

- Claude 的追加 = **同一轮内注入（引导型）**，不是「等本轮结束后另起一轮」的排队。
- 两侧的实际映射：Codex = 引导（`turn/steer`）；Claude = 同一轮内注入（引导型）。
- 第 1 节影响段不变：v0.1 的 UI 仍不得承诺两种方式并存，能力声明仍须把「排队」「引导」拆开分别置位。
- 证据：`tests/acceptance/f001/fixtures/claude-session-c-append.jsonl` 会话 C —— `tool_use`（Bash `sleep 5`）→ `tool_result` → 追加 user 帧 → 单个 `text` `"TURN1_DONE\n\nBANANA2"` → 单个 `turn_completed`。

## 修订记录（D-02 / D-06 源码复核，2026-09-18）

复核基线：dsh 镜像 `0d1f50007f`（= 根 `package.json` 的 `orkest.dsh.mirrorCommit`）。本节**更正**「修订记录（F001 T018 / T019 实测，2026-09-17）」第 2 条的“必须替换 agent 工厂”，并定下 v0.1 的恢复语义。

1. **活跃 agent 优先于工厂，工厂可以完全不参与。**
   `packages/api/session-controller/src/agent.ts:183-187` 的 `resolve()` 第一步即
   `const live = this.liveAgent(sessionId); if (live !== undefined) return live`，而 `liveAgent`
   （同文件 `:392`）读 `ctx.agents.get(sessionId)`。只要 Orkest 为该 session id 注册过活跃
   agent，dsh 的任何解析请求都直接命中它，`agents.resume()` → 工厂那条路不走。原结论只适用于
   “让 dsh 自己发起 resume”。

2. **为已持久化会话注册活跃 agent 的配方全部是公开契约**（参考实现即
   `packages/core/agent-loop/src/index.ts:866-930` 的 `resumeWith`）：
   ① `sessionPersistence.open(id, 'write')`（`packages/session/session-persistence/src/index.ts:162`）；
   ② `handle.read(0)` + `interruptedTurnClosers(events)`（`@deepseek-ai/dsh-session` 公开导出，
   `packages/core/session/src/index.ts:27`）并把闭合事件 append 回去；
   ③ `ctx.sessions.prepare(id, { seed, meta: handle.header, inheritedEventCount, eventState })`
   （`packages/core/session/src/index.ts:1001`）；④ `ctx.agents.register(agent)`。
   因此**不需要**关掉 `agent-loop` 行再 `insert`，也**不需要**接管 `turnBoundary` 投影（它有
   `agent-presets` / `session-title` / `tool-present` 三个 host 行在消费）。

3. **写所有权排他，是防静默劫持的安全阀。** `open(id,'write')` 的契约是“atomically claims
   single-writer ownership；an existing active owner rejects”，而 stock resume 的第一步就是取写
   所有权。只要 Orkest 持着自己会话的写句柄，stock resume 会**明确失败**，不会静默用
   `ReactLoopAgent` + 真实模型接管该会话。

4. **代价：执行器必须实现 Agent 的运行时 face**（`packages/core/agent/src/runtime-types.ts:164`
   起的接口增强）：`options` / `session` / `inbox` / `status` / `ctx` / `cancel()` /
   `whenIdle()` / `runMaintenance()` / `send()` / `followup()` / `steer()` / `inject()`。映射几乎
   一一对应：`steer` → codex `turn/steer` / claude 同轮注入；`followup` → 第 5 节的 Dispatch 层
   排队；`cancel` → interrupt；`status` 必须忠实维护（`session-controller/src/commands.ts:461`
   用 `agent.status !== 'running'` 拒绝 steer）。`inbox`（durable pending list，靠
   `agent/inbox/spliced` 折叠）v0.1 只做最小实现，dsh 排队 UI 的 pending 行随之置灰并说明。
   **T037 实测补充**：`prompt` 命令还要求 agent 携带**自己的 scope**——`fileUploads.bindPrompt`
   的 `assertAgentScope` 断言 `scopeOf(agent.ctx) === agent`
   （`packages/client/file-upload/src/index.ts:226-228`），不满足时整条 prompt 被折叠成
   `session/agent-busy: prompt rejected`（真实原因被吞，安装版 `details` 实测为空对象）。执行器
   必须用 `createScope(ctx, agent)`（`@deepseek-ai/dsh-scope`）为每个 agent 建作用域，并至少暴露
   `inbox.nextTurn` / `inbox.nextStep`（`commands.ts:587` 会读）。

5. **时机：懒注册不可行。** `resolveAgent` 既没有事件也没有可覆盖点
   （`ctx.typert.lookups.configure('agent', …)` 由 session-controller 独占），注册必须发生在会话
   被解析之前。v0.1 决策：**启动时对自己拥有的会话 claim 写所有权（不读日志、不建 agent），
   续聊经一次显式“接管”后再注册活跃 agent**；活跃 Room 的会话可选在启动时直接注册（同一套代码
   路径，设上限）。

6. **D-06 结论**：Orkest 写入的 dsh session 在 dsh 原生入口**可读**（轨迹复盘与兜底调试保留，
   ADR-0007 §2）；**接管后可写，且每一轮都经 Dispatch**（`Agent.followup` → Dispatch），不构成
   “绕过 Dispatch”的缺口；未接管时 stock resume 明确失败而非静默走模型。

7. **已实测（F001 T037，2026-09-18）**：在 dsh `0.1.6-alpha.1` + profile `orkest-f001-render`
   上，用上一次进程落盘的 13 事件会话验证，全程零模型调用。证据
   `spikes/render-agent/evidence/t037-takeover.log` 与 `t037-claim-only.log`：
   - 接管后 `resolveAgent` 得到 `class=ScriptedAgent isRegisteredInstance=true`，生命周期事件是
     `agent/created source=startup`，**没有** `source=resume class=ReactLoopAgent`——第 1、2 条
     成立，原「必须替换 agent 工厂」确认不成立；
   - 命令路径确实路由到被注册的 agent：`sessionController.cancel()` 实测到达脚本 Agent；
   - 只 claim 写所有权而不注册时，stock resume **明确失败**：
     `gateway/internal: resume failed … SessionAlreadyOwnedError`——第 3 条成立；
   - `prompt()` 另需 agent scope 与最小 inbox，见第 4 条的实测补充（属执行器 Feature 的实现
     要求，不影响接管结论）。

## 修订记录（v0.1 执行器扩容与协议收敛，2026-09-19）

### 1. v0.1 的执行器从两个扩到四个

用户决定 **OpenCode 与 zcode 都进 v0.1**（PRD §3.3、§4.6 同步）。因此 §1 的「适配器 × 运行时」
两维度不变，但协议族从两族变为三到四族：

| 执行器 | 协议族 | 载体 | 状态 |
|---|---|---|---|
| Codex | `codex_app_server` | `codex app-server` | F001 已实测（含审批转交与真实文本流式，2026-09-19 补测） |
| Claude Code | `claude_stream_json` | `claude -p --output-format stream-json` | F001 已实测，八项全成立 |
| OpenCode | `acp` | `opencode acp` | **R-001 已实测**：八项里七项成立，仅账户额度只读探测不成立 |
| zcode | `zcode_app_server` | `zcode-app-cli` 的 `app-server` 子命令 | **R-001 已实测**：会话 / 流式 / 审批 / 额度成立；**停止与运行中追加不成立** |

**ACP 仍是第一优先的新协议族。** 理由：它一次覆盖 OpenCode（今天就可用）、未来 Codex / Claude Code
的 ACP 支持，以及任何 ACP 兼容 agent；而自研的两套私有协议适配是长期维护成本最高的部分。

注意区分：dsh 自带的 `subagent/subagent-acp` 是**一次性**委派后端（与 `subagent-codex` 同样只跑
一轮、只返回最终答案），**不作为 Room 成员的执行载体**——本 ADR §1 的原判断不变。Orkest 要的是
可续接的 ACP **客户端适配器**，与 dsh 的 `acp/`（把 harness agent 暴露为 ACP server）方向相反。

### 2. R-001 是 F002 design 定稿的硬前置

适配层契约若只照 Codex 与 Claude Code 两族长出来，第三族（ACP）与 zcode 的形态大概率推翻它，
那就是一次返工。因此 `docs/research/R-001-opencode-zcode-executor-survey.md` 的五问结论必须在
F002 `design.md` 定稿前产出。R-001 不阻塞 F002 spec 起草。

### 3. 协议收敛观察点

自建的执行器适配层按 ADR-0004「自建项的复查与退出触发器」在**每次升级 CLI 或 dsh 时复查一次**：

1. Codex / Claude Code 是否已提供可续接的 ACP 服务端？
2. 若已提供，ACP 一族能否覆盖该 CLI 的续接、流式、停止、追加、审批、额度六项？
3. 覆盖成立时，新适配一律走 ACP，既有私有协议适配进入退役评估（不立即删除，先并存一个版本）。

复查结论记入对应升级提交与兼容矩阵。这条是「尽量使用上游最新能力、不为保留自建而滞留」这一纪律
在执行器上的具体落点。


## 修订记录（R-001 实测，2026-09-19）

依据：`docs/research/R-001-opencode-zcode-executor-survey.md` §6（真实 CLI 实测，探针与证据在
`spikes/executor-opencode/`、`spikes/executor-zcode/`）。实测版本：opencode `1.18.31`、
zcode-app-cli `3.11.2-22` / zcode-runtime `0.16.5`。

1. **协议族从「三到四族」定为四族。** OpenCode 走 ACP；**zcode 走它自己的 app-server**，不走 ACP。
   本 ADR §1 的表已同步。

2. **zcode 的形态判断被推翻。** 原记「大概率是纯 TUI，可能需在 `zcode-cli` 侧新增接口」不成立：
   `zcode-app-cli` 抽取的官方运行时自带一个方法齐全的 app-server（NDJSON，无 `jsonrpc` 字段），
   会话续接、结构化流、审批、模型 / 思考深度切换、用量统计都在协议面上。因此**不需要跨仓改动**，
   F002 `spec.md` 里那条外部依赖项可以关闭。

3. **zcode 有两项能力实测不成立，且都在上游运行时内部。**
   - `session/stop` 2ms 回 `{}` 后**轮次照常继续**产出文本增量，12s 后 `projection.status` 仍是
     `running`；
   - 轮次进行中 `session/send` 回 `accepted:true` 并产生 `turn.steerQueued`，但从不 `steerDrained`，
     轮次结束后也不另起一轮，输入**静默丢弃**。
   - 两项指向同一处状态跟踪（`activeAbortController` 在轮次仍在跑时即被清空——首次 `send` 之后
     300ms 再发第二条就已被接受，而协议规定此时应回 `-32010`）。这是**读运行时 bundle 得到的线索，
     不是实测结论**。
   - 对本 ADR §5 的影响：zcode 执行器的 `stop` / `steer_followup` / `queue_followup` **三位全 false**，
     UI 置灰并说明。「只提供停止按钮」这一条对 zcode 成员不可用，这是 v0.1 明确接受的降级。

4. **§5「审批」新增两条启用条件，与 claude 的 `--permission-prompt-tool stdio` 同类。**
   - opencode：本机没有 permission 配置时，ACP 面上**根本不产生**审批请求——工具静默直接执行。
     必须由适配器显式管理该配置并在「运行时 · adapter」页展示生效值。
   - zcode：审批应答必须回**选项自带的 `response` 对象**；把 optionId 当 decision 回过去，
     JSON-RPC 层不报错，事件流里却是 `permission.resolved{decision:"deny"}`。
   - 由此得出一条通则：`approvals` 只声明「协议支持」不够，还要有**运行时探测的「本机当前是否
     真的启用」**，否则「审批已转交」会是假阳性。落点是 F002 的 `ExecutorDescriptor`。

5. **「协议收敛观察点」第一次评估：现在不能收敛。** 实测 `codex 0.154.0` 子命令表里没有 `acp`，
   `claude 2.1.274` 也没有。ACP 一族 v0.1 只覆盖 OpenCode，三问维持原样，下次升级 CLI 时复查。
   附一条**未验证**的观察留给复查：codex 有子命令 `queue`（"Queue a message for an existing
   session"），与本 ADR §5「Codex 无原生排队」（针对 app-server 协议面）是否同一回事尚未验证。

6. **载体解析纪律**：本机 `~/.local/bin/zcode` 是用户自己的分发脚本，裸 `zcode` 走**桌面应用**
   启动器（有副作用、污染 stdout）。适配器必须解析到 `zcode-app-cli` 的 shim 再加 `app-server`，
   不能按名字盲调。

## 修订记录（F001 T033 / T038 补测，2026-09-19）

依据：`spikes/executor-codex/`（探针与判定）、`tests/smoke/codex.test.ts`、`spikes/first-response/out/report.md`。
实测环境：codex `0.154.0`，直接使用本机 `~/.codex`（只读，不复制凭据 —— §4「凭据纪律」）。前置：周额度恢复
（`account/rateLimits/read` → `ordinaryUsageAllowed = true`，primary（5h）/ secondary（weekly）`usedPercent = 0`）。

1. **「修订记录（F001 T015 / T016）」第 5 条的未闭合项闭合。**
   - **Codex 审批转交端到端成立**：专用 `approvalPolicy: 'untrusted'` + `sandbox: 'workspace-write'`
     的 app-server 会话派一条「写工作区外文件」的命令，实测收到 1 次
     `item/commandExecution/requestApproval`；按协议要求的 `{ decision }` 应答形状转交并应答后轮次正常完成。
   - **Codex 真实文本流式成立**：普通轮次观察到 `item/agentMessage/delta` 映射出的 `text` 事件。
   - 判定从事件推导（`spikes/executor-codex/verdict.ts` 的 `classifyApproval`），不再由常量赋值；
     真实窗口入库为 `tests/acceptance/f001/fixtures/codex-approval-probe.jsonl`，离线回归
     （`spikes/executor-codex/tests/verdict.test.ts`）复现结论、不消耗额度。冒烟
     `ORKEST_SMOKE=1 node --test tests/smoke/codex.test.ts` 6/6 通过，流式子测试不再 skip。
2. **「排队追加不成立」结论不变**：`turn/start` 在活动轮次中仍只返回当前 turn id。§5 的
   「v0.1 只提供引导、排队置灰」维持原判。
3. **首响基线补齐（T038）**：codex 冷启动「派工→首个可见事件」p50 7298.0 / p95 8234.5 ms、
   热会话 p50 1510.9 / p95 5760.0 ms（各 12/12 健康样本）；claude 冷 4864.5 / 6628.3 ms、
   热 878.0 / 1361.2 ms。报告 §6「未满足项」为空。口径（执行器层首响、首个可见事件、claude 侧
   含 hooks 开销）见 `spikes/first-response/README.md`。

## 修订记录（P-SUBPROC / P-SUBPROC-SSH 实测，2026-09-19）

起因是讨论远程运行时时按「复用优先」纪律去上游搜了一次「进程管理」，发现 dsh 的
`subprocess` seam 带 provider 模型。两轮探针（`spikes/subprocess-probe/`）实测后，
本 ADR §1 的「运行时」一维落到具体实现上，结论如下。

### 1. runner 建在 `ctx.subprocess` 上，不自建进程管理

`ctx.subprocess` 是 dsh 的统一子进程服务，其 README 明确说它覆盖 **out-of-process
subagent backends**（dsh 自己的 `subagent-codex` 就是这么起的）。实测三项（本机）：

| 探针 | 结论 |
|---|---|
| P1 常驻进程 + 双向流式 | **成立**（首个往返 134ms，回应后进程仍存活） |
| P2 流式不被缓冲成批 | **成立**（20 次往返 p50 = 0ms，max = 1ms） |
| P3 进程树回收 | **成立**（孙进程在 `terminate()` 后不存活，`waitForExit()` 返回 true） |

因此 **`orkest-runner-local` 不得自己 `child_process.spawn`**。它退化为一层薄适配：
把 Orkest 的执行器语义映射到 seam，并保留「CLI 探测、登录态、额度」这些 seam 不管的部分。

`terminate()` 作用于 **managed range** 而非单个 pid，`waitForExit()` 等的是「这个 range
空掉」而不是「被拉起的命令报告结果」——这比自写 `killProcessTree` 更严，后者要自己处理
孙进程、僵尸与竞态。

### 2. 远程运行时不需要自建传输层

`subprocess-ssh` 与 `subprocess-local` 实现同一抽象（`SshSubprocessRuntime extends
SubprocessRuntime`，`spawn` 签名一致），流式是架在 SSH 转发 socket 上的真实 Node stream，
不是收集回放。把同一组探针跑在 SSH provider 上，**调用代码一行未改**，三项全部成立：

| 探针 | local | ssh |
|---|---|---|
| P1 | 成立（134ms） | 成立（782ms） |
| P2 | 成立（p50 0ms / max 1ms） | 成立（p50 3ms / max 3ms） |
| P3 | 成立（host `local-dev`，pid 230 万量级） | 成立（host `remote-ssh`，pid 165 / 172） |

**结论：「换 provider 即远程」成立。** 本 ADR §1 原文「以后增加远程 runner 即支持多机」
因此有了具体路径——不是自研 `runner-remote` 的传输层，而是装 dsh 的 ssh 家族
（`ssh` / `subprocess-ssh`，必要时加 `fs-ssh` / `sandbox-ssh`）并配置一台主机。

### 3. 远程机器的七条前置（「添加机器」流程必须覆盖）

可执行版本见 `spikes/subprocess-probe/setup-ssh-remote.sh`。这些是真实部署绕不开的：

1. 远程是 POSIX 主机，有 sshd 与**绝对路径**的 node。
2. **sshd 必须允许转发**：stdio 走 Unix socket 的 StreamLocal 转发
   （`ssh -O forward -L <local_sock>:<remote_sock>`）。Alpine 的 openssh 默认
   `AllowTcpForwarding no` 会把 StreamLocal 一起禁掉，表现为
   `Received request to connect to path ... but the request was denied`；加固过的服务器常关这项。
3. **helper 不是一个文件**：它 import 同目录 chunk 并依赖 `@deepseek-ai/cordis` 等包，
   实测远程需 `npm i @deepseek-ai/dsh-ssh` 装约 30 个包。远程要么能访问 registry，
   要么由用户传一个打包好的目录。
4. **helper 哈希校验只覆盖入口文件**：`helperHash` 不匹配直接拒绝连接，但同目录的依赖
   chunk 不在校验范围内。
5. **host alias 必须落在用户系统的 `~/.ssh/config`**：dsh 调 `ssh <host>` 且**不传 `-F`**，
   而 OpenSSH 按 passwd 的家目录找 config（**不读 `$HOME`**）。**这决定了「添加机器」流程
   无法做到全自动**——必须引导用户改系统 SSH 配置，或要求预先配好。这一条是产品约束，
   不是实现细节。
6. **免密 + 已知主机**：dsh 固定传 `BatchMode=yes`（不能有交互，必须是 key）与
   `StrictHostKeyChecking=yes`（`known_hosts` 须预置）。
7. `SshConnection` 的 `requestTimeoutMs` / `maxFrameBytes` / `maxPending` / `leaseMs`
   在 TS 类型上标可选，Zod schema 却必填，缺任一项构造即抛 `ZodError`。

### 4. 对既有条款的影响

- §1 的「适配器 × 运行时」两维度不变；变的是「运行时」这一维的实现归属。
- 适配器仍然**不得直接 spawn**（F002 design §2 的硬约束），本次实测为它补上了「seam 确实
  够用」的证据。
- **本机 runner 与运行时工作面都属 Core**（2026-09-19 修订）：Core 的定义是「最小受支持
  Orkest」，而核心旅程包含派工；派工前必须知道「派给谁、能不能派」，额度与登录态又是 PRD §3.4
  的一等约束，看不到就是盲派。运行时页左栏固定一行（本机 hostname），主栏是本机 runner 的
  adapter 清单。**多机接入是增强**——没有它单机旅程照样完整，由后续的 `orkest-runner-remote`
  承担（远程 runner + 机器接入管理，传输复用本节 §2 的 ssh 家族）。定位几经调整，最终判据是
  **Core 的最小完整性**，不是「界面长什么样」（架构 §3.1）。
- **dsh 原生执行器在运行时页占一个 tab，但与 CLI 类不同构**：它不驱动外部 CLI，因此没有 CLI
  路径 / 版本 / 登录态 / 终端登录命令，只有模型与额度（走 API key）。（**F041 修订**：原生成员执行器可用时该 tab 是可派工执行器读数，
  不可用时写原因与处理办法；见文末「修订记录（F041）」。）它同时是协调者的默认载体
  （ADR-0011 §3），其模型与 key 的配置复用 dsh 上游的设置页（`ui-settings-models`，经 ADR-0010
  的设置 shell 原样呈现），Orkest 不自建。
- 升级 dsh 时按 ADR-0004 的「自建项复查」逐条核对：`subprocess-local` 的 alpha 标签为
  `0.1.6-alpha.2`，与仓库锁定的 dsh 主版本 `0.1.6-alpha.1` 不同步，monorepo 各包独立发版。

## 修订记录（F009 T032 实测，2026-09-26）

**「会话在 Orkest 面板内的绑定渲染」成立。** 替换修订记录（F001 T018 / T019）第 3 条中「session 在 Orkest 面板内的
绑定渲染未验证」：Orkest `main` 面板可以 retain 真实 CLI 执行会话，并在面板内渲染它的轨迹。

- 做法（F009 spec Q-004、design §6）：轨迹副栏以 `sessions.retain(executor_session_id)` 取会话，在显式 `SessionProvider`
  内渲染公开 Factory `conversation.content`，视图经其本地位置 `views` 固定为 `trajectory`；副栏容器内按
  `[data-composer-seat]` 隐藏 Factory 自带的输入框座位（审批仍在 Room 时间线处理），不注册全局 `conversation.composer`。
- 证据：`tests/smoke/f009-workbench.test.ts` 的 T032 用例，真实 dsh（runtime `0.1.6-alpha.2`）+ 真实 `claude` CLI +
  真实浏览器，2026-09-26T14:05 通过——轨迹工具栏可见、轨迹区高度 807px（断言 > 100）、副栏内输入框座位全部不可见、
  页面只有一个可见的派工输入框。截图保存在本机会话草稿目录，不入库。
- 版本边界：`conversation.content` Factory 只在 dsh client `0.1.6-alpha.2` 存在；仓库锁定的 client `0.1.6-alpha.1`
  没有它，副栏显示说明文字而非空白（ADR-0004 修订记录）。升级 dsh client 时按 ADR-0004「自建项复查」核对该 Factory
  与 `[data-composer-seat]` 属性，二者由 core-ui 上游契约测试锁定。


## 修订记录（F007 实现期实测，2026-09-27）

实测环境：opencode `1.18.32`、ACP SDK `@agentclientprotocol/sdk 1.4.0`、dsh `0.1.6-alpha.2`。证据：`spikes/executor-opencode/README.md`「门前探针」、
`spikes/executor-opencode/evidence/t005-config-options.json`、`tests/acceptance/f007/README.md`。

1. **OpenCode 成员的 HTTP 服务与威胁模型**：每个 `opencode acp` 进程自带本机 HTTP 服务（门前探针 P2）。适配器为每个进程生成一次性
   随机口令注入 `OPENCODE_SERVER_PASSWORD`、强制 `OPENCODE_ENABLE_QUESTION_TOOL=0`，两项最后合并、调用方 env 顶不掉；口令按值从
   全部出站事件里脱敏。真实冒烟（`tests/smoke/opencode-isolation.test.ts`）：无凭据与错误口令 401、正确口令 200、调用方传入的口令与
   提问开关都被覆盖。只挡无凭据直连，不挡同用户刻意读进程环境与成员自身（F007 spec FR-010）。
2. **审批注入与判据**：只在全局注入会被项目 / 用户的 `agent.<name>.permission` 压过（P12，开工当日在 1.18.32 复现）；注入写到全局与
   每个 agent（带原 mode），`task: deny`，`experimental.continue_loop_on_deny: true`（拒绝后成员同轮继续，真实冒烟复现）。生效规则只取
   `opencode agent list --pure`，每次执行在会话 agent（`configOptions` 中 mode 的当前值）上按 F007 FR-004 判据核验，不通过即 fail closed。
3. **ACP SDK 的两处缺省行为与 Orkest 口径相反**（开工当日实测）：未实现的 `fs/*` / `terminal/*` 反向请求被 SDK 自动回「成功」；未知
   种类的 `session/update` 被 SDK 的 zod 校验丢弃。协议层 `executor-acp` 显式把前者回 `-32601`，并在报文进 SDK 前截获全部通知。
4. **宿主工具权限请求与入参的先后不固定**：门前探针 P5S 是入参（`tool_call_update.rawInput`）先到，真实冒烟见到权限请求先到 1ms。
   协议层在缓存无入参时最多等 2s，超时才按「宿主未收到入参」回 `reject_once`。
5. **按轮模型 / 深度**：`session/new` 回执的 `configOptions` 含 `model` / `effort`（`thought_level`）/ `mode` 三项，
   `session/set_config_option` 当场生效（T005），故 OpenCode 的 `per_turn_model` / `per_turn_effort` 声明为 true。
6. 升级 opencode 时按 ADR-0004 重跑：R-001 §6.1 判定表、门前探针 P1–P16（至少 P2 / P3 / P5 / P6 / P12 / P15）与
   `ORKEST_SMOKE=1` 的 `tests/smoke/opencode*.test.ts`。

## 修订记录（F041 dsh 原生成员执行器，2026-11-10）

推翻「dsh 原生 agent 作为兜底执行器 / 只作协调载体」的定位（F014 Q-002 的「不补原生成员执行器」部分），依据 F041 spec Q-001 / Q-002（用户 2026-11-10）。

1. **形态 = B：独立进程 ACP**（spec Q-001）。原生成员不是进程内 `ctx.agents` 驱动的 dsh agent，而是经 `ctx.subprocess`（#1）拉起
   `dsh --profile orkest-member-<所属 profile> [--patch …]`（acp 组合的私有 profile，每个成员一个进程，argv 无 `acp` 子命令），Orkest 作为
   ACP 客户端复用 `executor-acp`（客户端、审批转交、事件映射、只读探测），交接走 MCP stdio 宿主工具（`mcp__orkest__handoff`）。因此与
   OpenCode / Claude Code 成员同构，不违反 system-design「禁止 dsh 自己的 loop 驱动 Orkest 拥有的会话」——私有进程驱动的是它自己的会话。
   执行器 id `dsh-native`（与运行时 tab、协调载体引用一致），协议族 `dsh_native`（词表原已保留）。
2. **进 Core bundle**（spec Q-002）：执行器共享层（runner-local + executor-shared）与 `executor-dsh-native` 并入 Core，只装 Core 即可派工；
   启动门控检测改按 `--dump-config` 的 `orkest-executor-shared` 行判定（#29）。
3. **能力位**：`resume` / `stop` / `per_turn_model` / `per_turn_effort` = true；`steer_followup` / `queue_followup` = false（dsh ACP 拒收运行中的
   第二个 prompt）；三档审批都绑定进程（拉起时的档位补丁，严格档另挂 `PreToolUse → ask` hook 层）；无持久授权（「总是允许」置灰）。
4. **协调载体不变**：仍经 `ctx.llm` 直调，不经成员进程；载体引用与成员组合统一为 `dsh-native//<provider>%2F<model>/<effort>`（DQ-006），
   深度段作为 `reasoningEffort` 下发（F041 T009b）。
5. 隔离口径见 ADR-0012「修订记录（F041）」与静默失效 #50；升级 dsh 时重跑 `spikes/dsh-native-member-probe/` 与
   `ORKEST_SMOKE=1` 的 `tests/smoke/dsh-native*.test.ts`，并更新 `packages/executor-dsh-native/expected-rows.json`。

## 修订记录（F046 在终端登录，2026-11-22）

修订 §4「认证」的 OAuth 一条，依据 F046 spec §7「推翻已收口口径」（用户 2026-11-21 立项、选方案 B、进 v0.1 门内）。

1. **Orkest 可以替用户打开终端并填好命令**：codex 与 Claude Code 的 adapter 页「在终端登录」跳到 Orkest 专用工作区（`<profileDir>/orkest/host-terminal`）的
   dsh 空白会话页，在 dsh 自带的右侧栏终端里写入一次登录命令（codex `<路径> login --device-auth`，Claude Code `<路径> auth login`），**不写回车**，由用户自己执行。
   OpenCode 仍只显示「终端登录命令」。
2. **凭据纪律不变**：Orkest 不运行登录命令、不读终端输出（只读终端视图的五个状态字段）、不转发设备码或授权码、不读写或复制 CLI 凭据；终端只经与右栏同一个视图写入
   （静默失效 #52）。终端的权限与暴露面沿用 dsh web（启动 token、签名 cookie、Host 防护），本条不新增 Remote 接口。
3. codex 统一用设备码登录（本机与远程同一条命令）：浏览器回调式登录在远程不可用。
4. **改版：弹窗登录（2026-11-22，用户裁决）**：主路径改为登录弹窗——Orkest 在主机终端会话里新建一个**不显示**的登录终端（dsh 网页终端，Orkest 自取的 key），运行官方登录命令，**读该终端的输出**解析授权网址与一次性码显示在弹窗里；Claude Code 的授权码由用户在弹窗输入框填写，Orkest 校验为单行后**写回该终端**交给 CLI。第 2 条「不读终端输出、不转发设备码或授权码」相应收窄为：只读写 Orkest 自建的登录终端，解析结果与授权码只在浏览器内存里、不落盘、不记日志、不外发；凭据文件仍由 CLI 自己写，Orkest 不读不复制；右栏终端（「改用终端」兜底）仍按第 2 条。用户原话：「这其实不算中继凭据，就是提升了用户体验了，全程还是用官方 cli 的登录流程的」。静默失效 #52 随之扩展。

## 修订记录（F047 agy 执行器，2026-11-23）

新增可选执行器 agy（Google Antigravity CLI），依据 F047 spec §7（用户 2026-11-22 立项、进 v0.1 门内；R-010 否决 dsh provider 与凭据代理两条路）。

1. **ACP 族第三个实现**：`agy acp --disable-telemetry --gemini-dir <profile 数据根>/orkest/agy-home/.gemini`，复用 `executor-acp`，只实现档案（`packages/executor-agy`）。不走 `agy --output-format stream-json`（私有协议，ACP 是其超集）。
2. **`executor-acp` 的两处通用扩展**（协议层仍不出现 agent 名）：会话打开后的档案钩子 `afterOpen`（建会话 / 续接之后、按轮覆盖之前；agy 在这里设 `mode = default`，并补回续接回执缺的 `configOptions`）；禁用工具命中即结束进程的 `forbiddenEndsProcess`（agy 的子代理与定时任务在本轮之外异步运行，只取消本轮挡不住）。禁用工具与逐次审批闸的入参统一为 `tool_call` 首帧事实（`title` / `kind` / `locations`）。
3. **认证**：私有目录单独登录一次、不复制凭据（§4「认证」不变）。登录与首次引导一条命令 `env HOME=<私有 HOME> agy`（agy 的默认行为），经 F046「在终端登录」的主机终端预填；agy 不走 F046 的登录弹窗（首次引导要在 agy 交互界面里完成）。
4. **能力位**：`resume` / `stop` / `approvals` / `per_turn_model` / `per_turn_effort` = true；`steer_followup` / `queue_followup` = false（agy 运行中只排队）；`rate_limits` = false（agy 不提供额度接口，运行时页只显示订阅等级）。三档一律 `mode = default`，禁止自动模式。
5. **自动升级**：agy 后台自动升级、官方无锁版本办法——不锁版本，只读探测核验 ACP 能力形状与服务名，不符即离线 `incompatible_version`；升级后重跑 `ORKEST_SMOKE=1` 的 `tests/smoke/agy*.test.ts` 与 `spikes/agy-acp-probe/`。隔离口径见静默失效 #53。

