# `@qiaozhi/orkest-executor-codex`

F002 的 **codex 执行器适配器**（T016 / T017 / T018 / T019）：把 `codex app-server --listen stdio://`
的协议族映射到统一的 `ExecutorEvent` 流与 `ExecutorSession` 控制面。

## 一句话边界

**协议归本包，机制归 `executor-shared`，进程归 `runner-local`（→ `ctx.subprocess`）。**

| 职责 | 归属 |
|---|---|
| spawn / 回收 / 输出捕获 / 可执行文件查找 | `runner-local`（本包只调 `runner.spawn` / `runner.run`，源码里没有 `node:child_process`） |
| 握手序列、方法名、帧形状、审批帧、状态机 | 本包（`frames.ts` / `thread.ts` / `mapping.ts` / `approvals.ts` / `session.ts`） |
| CLI 版本、登录态、额度、模型目录 | 本包（`detect.ts` / `account.ts`），进程通道仍走 `runner` |
| Agent face、会话所有权与接管、投递纪律、遥测、事件写 session | `executor-shared`（本包不写 session、不注册 agent） |

本包**不读不复制凭据文件、不改用户 CLI 的全局配置**：登录态只由 `account/read` 回答；
API key 只经 `env` 注入（`AdapterOpenInput.env` 或工厂的 `env`）。

## 对外面

- 插件行：`name` / `inject = ['orkestRunner', 'orkestExecutors']` / `apply(ctx, config?)`；
  `Config = { cliPath?, verifiedRange? }`。`apply()` 用工厂建适配器 → 注册 → 把注销与
  `disposeAll()` 挂到 `ctx.effect`。
- 工厂（测试与真实 CLI 冒烟 T101 直接用它，绕过 dsh 容器）：

  ```ts
  createCodexAdapter({
    runner,            // LocalRunner（必需）
    executorId,        // 缺省 'codex'
    cliPath,           // 显式路径优先于 CODEX_BIN / PATH
    verifiedRange,     // 缺省 '>=0.150.0 <0.200.0'（F001 实测基线 0.154.0 在其中）
    env, model, effort, sandbox, now,
  }): CodexAdapter     // ExecutorAdapter + disposeAll()
  ```

- 审批策略（F018）：不再是适配器级选项，按**每次请求**的审批档下发——open 入参 `approvalTier` 决定
  `thread/start|resume` 与首轮 `turn/start`，`continue(prompt, { approvalTier })` 决定该轮 `turn/start`；不带按 `standard`。
  严格档 `untrusted`，标准 / 自动档 `on-request`；三处都显式 `approvalsReviewer: 'user'`（不下发就继承用户全局的
  `auto_review`），`sandbox: 'workspace-write'` 不变，cwd 的内存信任覆盖（静默失效清单 #24）照旧。封闭形态的 `turn/start`
  不带审批参数（thread 固定 `never`）。
- 审批请求带调用摘要 `subject`：`tool` 为请求类型（`commandExecution` / `fileChange` / `permissions`）、`call_id` 为
  `itemId`、命令原文、补丁文件列表（取同一 item 的 `item/started`）、请求自带的 `cwd`（`reported`；没带则 `unknown`）。
  工具结果带 item 终态 `status`（失败 / 被拒 / 退出码非零 → `failed`，取消 → `cancelled`）。

- 方法映射（实测：codex-cli 0.154.0 的 `generate-json-schema` + F001 入库 fixture）：

  | 能力 | 帧 |
  |---|---|
  | 握手 | `initialize`（`clientInfo` + `capabilities.experimentalApi`）→ `initialized` 通知 |
  | 起会话 / 续接 | `thread/start`（`ephemeral:false`）/ `thread/resume`（返回 id 不符即失败） |
  | 发起一轮 | `turn/start`（文本项带 `text_elements`；`model` / `effort` 可 per-turn 覆盖） |
  | 流式 | `item/agentMessage/delta`、`item/reasoning/*Delta`、`item/started|completed` |
  | 引导追加 | `turn/steer`（**必须带 `expectedTurnId`**；没有在飞轮次 → `not_deliverable`） |
  | 排队追加 | **无此方法**（能力位 `queue_followup=false`，原因可读） |
  | 停止 | `turn/interrupt{threadId, turnId}` |
  | 审批 | `item/commandExecution|fileChange|permissions/requestApproval`（服务端请求） |
  | 提问（前瞻） | `item/tool/requestUserInput` → `input_request`（契约第十种 kind） |
  | 登录 / 额度 / 模型 | `account/read`、`account/rateLimits/read`、`model/list`（一次性进程，用完回收） |

- 事件状态机：`starting`（进程拉起）→ `ready`（握手完成）→ `running`（`turn/started`）→
  `awaiting_approval`（审批 / 提问请求）→ `running`（应答后）→ `idle` / `stopped`
  （`turn/completed`；`interrupted` 系落 `stopped`）→ `exited`（进程退出，迭代结束）。
  进程被外部杀死时先发 `error(process_exit)` 再发 `exited`。
- 每个事件都过 `stampEvent`，`elapsedMs` 以「本次执行被受理」为 0 点（`open()` 进入时刻；
  `continue()` 起新一轮时重置）。

## 能力位（探测优先）

| 位 | 值 | 依据 |
|---|---|---|
| `resume` / `stream_events` / `stop` / `rate_limits` | true | 上表的方法在 0.154.0 上实测 / schema 存在 |
| `steer_followup` | true | `turn/steer` + `expectedTurnId` |
| `queue_followup` | **false** | app-server 无入队方法；活动轮次中 `turn/start` 只返回当前 turn id，也不产生 `thread/queue/changed` |
| `structured_output` | **false** | 协议有 `turn/start.outputSchema`，但本适配器 v0.1 未透出该入口（`AdapterOpenInput` 无该字段） |
| `approvals` | true | 三类 `requestApproval` 服务端请求 |
| `approvals_active` | **探测专属** | 见下 |

`approvals_active` 的判定（`approvalsActiveFor`，必须带可读原因）。一个位表达不了逐任务的档位，**按缺省档（标准，
`on-request`）评估**，原因尾注写明按档下发：

- 离线 → `false`（观测不到）；
- `approvalPolicy: 'never'` → `false`；`sandbox: 'danger-full-access'` → `false`；
- `approvalPolicy: 'untrusted'` → `true`（非可信命令一律先问；F001 T033 实测形态）；
- `approvalPolicy: 'on-request'`（**缺省档**）→ `false`：由模型决定何时请求审批，
  「本机是否真的会产生审批请求」判定不出来，**按 false 处理并不猜**——宁可让 UI 置灰，
  也不制造「审批已转交」的假阳性（AC-013）。严格档的任务下发 `untrusted`，非可信命令一律先问。
- CLI 在缺省档会话的 `thread/start|resume` 应答里**实报**的 `approvalPolicy` / `sandbox` 优先于配置推断
  （硬证据）；严格档会话的实报值只是下发值的回显，不计入。

## 额度口径（FR-009）

`account/rateLimits/read` 的 `primary` / `secondary` 窗口原样呈现（`resetsAt` 由 epoch 秒换算为
毫秒），`note` 写明来源；账户查询失败时**降级为 `auth.state = 'unknown'` + note**，
不把「账户服务不可用」误报成「CLI 不可用」（路径 / 版本照常给出）。
`account/read` 用 `refreshToken:false`：不主动刷新 token，避免动用户的登录态。

## 未实测 / 已知限制（不要当成结论）

1. **审批转交**在真实 CLI 上由 F001 T033 实测（`untrusted` + `workspace-write` 派越界写命令）；
   缺省档（标准）下发 `on-request`，因此 `approvals_active=false`，codex 侧的 AC-007 冒烟会**明确跳过**
   （设计如此：`tests/smoke/codex.test.ts` T104 的 skip 分支）。
2. `item/tool/requestUserInput` → `input_request` 的映射是**前瞻性**的：0.154.0 的 schema 里有该
   服务端请求，本仓**没有实测**它被触发过。契约没有「回答提问」的入口（`ApprovalResponse` 只有
   allow/deny），因此 `approve` 对它只能回空答案 `{answers:{}}`（让 CLI 不悬挂），如实记在此处。
3. `mcpServer/elicitation/request` 以 `{action:'decline'}` 明确拒绝并落 `raw`：v0.1 不转交给用户。
4. `model/list` 是否在所有登录形态下可用未实测；失败时 `availableModels` 省略并把原因写进
   `rateLimitsNote`，不静默。
5. `thread/resume` 只实测过「同一进程重启后接回同一 thread」（F001 T015 场景）；跨 home 或
   跨版本续接未验证。

## 测试（离线、不消耗额度）

```sh
node --test "packages/executor-codex/tests/*.test.ts"
```

- `tests/fake-app-server.ts`：假 `codex app-server`（按真实帧形状应答，守住握手顺序，
  `turn/steer` 缺 `expectedTurnId` 就回错）。
- `tests/support.ts`：假 `LocalRunner`、探测结论、事件收集与等待工具。
- `mapping.test.ts`（T016 / AC-001）：帧序、`text_elements`、十种 kind 全覆盖、状态序列、插件行。
- `turn-control.test.ts`（T017 / AC-006）：`expectedTurnId`、无在飞轮次的结构化拒绝与「不缓存」、
  `turn/interrupt` 停止终态、`queue_followup=false` 的原因。
- `approval.test.ts`（T018 / AC-007）：三类审批的事件与**不同应答形状**。
- `account.test.ts`（T019 / FR-009）：登录态、额度窗口、模型目录、版本告警、缺 CLI 离线且不影响其它 adapter。
