# `@qiaozhi/orkest-executor-claude-code`

F002 的 **claude 协议族适配器**（T020 / T021 / T022 / T023）：把本机 `claude` CLI 变成
Orkest 可驱动、可续接、可引导、可停止、可审批转交的执行器。

## 一句话边界

**本包只做协议。** 进程来自 `runner`（`LocalRunner` → `ctx.subprocess`），
dsh session 与 agent 注册归 `executor-shared`——本包不写 session、不注册 agent、不 spawn 进程。

| 职责 | 归属 |
|---|---|
| spawn / 回收 / 行流 / 可执行文件查找 | `@qiaozhi/orkest-runner-local`（其下是 dsh `ctx.subprocess`） |
| CLI 探测（路径 / 版本）、登录态、额度 | 本包（`adapter.ts` / `account.ts`）——runner 不认识 CLI |
| 帧 → `ExecutorEvent`、状态机、控制通道、审批转交 | 本包（`mapping.ts` / `frames.ts` / `session.ts` / `control.ts`） |
| dsh Agent face、会话所有权与接管、遥测 | `executor-shared` |

## 对外面

```ts
// 插件行：apply() 内部只用 createClaudeAdapter 这一条装配路径
export const name = '@qiaozhi/orkest-executor-claude-code'
export const inject = ['orkestRunner', 'orkestExecutors'] as const
export interface Config { cliPath?: string; verifiedRange?: string }
export function apply(ctx: Context, config?: Config): void

// 工厂（smoke / 测试直接调它，绕过 dsh 容器）
export function createClaudeAdapter(options: {
  runner: LocalRunner
  cliPath?: string
  verifiedRange?: string
  env?: Readonly<Record<string, string>>
}): ClaudeCodeAdapter
```

`claude-code` 适配器 id、`claude_stream_json` 协议族；`descriptor.capabilities` 是**声明候选**，
生效值以 `probe()` 为准（共享层按 `resolveCapabilities` 合并）。

## 启动参数（契约锁）

```text
claude -p --output-format stream-json --input-format stream-json --verbose \
       --permission-mode default --permission-prompt-tool stdio \
       [--model <id>] [--effort <level>] [--resume <session_id>]
```

- 前六个是**必需**的：缺 `--verbose` 时 stream-json 不给内容帧；缺
  `--permission-mode default --permission-prompt-tool stdio` 时 CLI **静默自动拒绝**工具调用
  且不报错（ADR-0009 检视 E-03）。`tests/mapping.test.ts` 与 `tests/approval.test.ts` 用
  **相邻参数序列断言**直接锁死，并各带一条「去掉该 flag 后同一断言必须失败」的负例。
- 本机 claude `2.1.274` 实测：`--permission-mode default` 被接受（`--permission-mode bogus`
  会被 commander 拒绝，说明取值校验生效，而 `default` 是未被 help 列出的合法别名）；
  `--permission-prompt-tool stdio` 被接受；`--effort` 的合法值是 `low/medium/high/xhigh/max`，
  非法值只警告并回落默认。
- `--model` / `--effort` / `--resume` 只在调用方显式给定时出现（spec 不变量 2：不拼无来源文本）。
- 进程环境只经 `spawn.env` 注入：`options.env`（插件配置）与 `input.env`（调用方，API key 走这里）
  合并，**不进 argv、不落盘、不进日志**（DR-002）。

## 事件与状态

- 帧一律经 `mapClaudeFrame` → `ExecutorEventDraft`，由会话层用 `stampEvent(draft, at, elapsedMs)`
  补齐时序；`elapsedMs` 从**本次执行被受理**（会话构造）算起，同一会话内所有事件共用同一基准
  （测试直接断言 `at - elapsedMs` 只有一个取值）。
- 映射：`assistant` content block → `text` / `thinking` / `tool_use`；`user.tool_result` →
  `tool_result`；`result` → `turn_completed`（带 CLI 给的 usage）+ `is_error` 时补 `error`；
  反向 `control_request{can_use_tool}` → `approval_request`；`stream_event` 的
  `content_block_delta`（本适配器未开 `--include-partial-messages`，属防御性映射）→ `text`/`thinking`；
  其余一律 `raw`（不丢信息）。
- 状态序列：`starting` →（initialize 应答）`ready` →（起轮次）`running`
  →（can_use_tool）`awaiting_approval` →（应答）`running` →（result）`idle`；
  `interrupt` 后 result 带 `aborted_streaming` → `stopped`；进程退出 → `exited`（事件迭代结束）。
- `system:init` 不产生事件：它只提供 `session_id`（`sessionRef` 的来源），`ready` 由控制握手驱动。

## 能力位口径（`probe()`）

| 位 | 值 | 依据 |
|---|---|---|
| `resume` | true | `--resume <session_id>`，F001 T016 实测 |
| `stream_events` | true | `--output-format stream-json` 逐行原生帧 |
| `steer_followup` | true | 运行中写 stdin 的 user 帧在**工具边界注入当前轮**（同一 result 内作答） |
| `queue_followup` | **false** | CLI 无排队方法：注入语义是同轮引导，不是排队；排队落点在 Dispatch |
| `stop` | true | `control_request{interrupt}` → `terminal_reason=aborted_streaming` |
| `approvals` | true | 反向 `can_use_tool`（需两个权限 flag） |
| `approvals_active` | 探测 | **仅**由「启动参数真的带了审批启用路径」×「本机 `permissions.allow` 是否覆盖全部会触发审批的工具」推导，不由 `approvals` 推出 |
| `rate_limits` | **false** | claude 没有 codex 那样的对等只读接口；拿不到就 false/unknown，不猜 |
| `structured_output` | **false** | 本适配器以 stream-json 交付，未接入 `--json-schema`：「CLI 有」≠「本适配器支持」 |
| `per_turn_model` | **false** | 模型只在进程启动时经 `--model` 下发；续派带模型覆盖会被拒绝（`unsupported`），换模型需新起一次执行 |
| `per_turn_effort` | **false** | 深度只在进程启动时经 `--effort` 下发（同上限制） |

离线（缺二进制 / 未登录）时 `state: 'offline'` + `offlineReason`（首段是失败分类词），
`approvals_active` 落 false 并写明「协议支持不等于本机启用」。

## 审批与本机 `permissions.allow`（FR-008 / NFR-003）

- 反向 `can_use_tool` → `approval_request` 事件 + `awaiting_approval`；`approve()` 回
  `control_response{subtype:"success", response:{behavior:"allow", updatedInput}}`（allow 把
  原工具入参原样带回，deny 带 `message`）。对未知 `requestId` 的应答立即结构化拒绝
  （`not_deliverable`）。
- 被本机 `~/.claude/settings.json` 的 `permissions.allow` 命中的工具由 CLI 直接放行，
  `can_use_tool` 永不出现。该事实经 `probe().reasons.approvals_active` 与
  `describeAllowSurface()` 暴露（`readAllowSurface()` **只读该文件的权限段**，同文件里的
  `env` 等字段一律不取、不进日志）。
- 不读、不复制任何凭据文件；登录态只走 `claude auth status`。`tests/approval.test.ts`
  用源码扫描守住这条（凭据文件名 + `node:child_process` 导入）。

## 账户口径（FR-009）

- 登录态：`claude auth status` 的 JSON（`loggedIn` / `authMethod` → `AuthState`）。
  `loggedIn=false` → 该 adapter 离线（`not_signed_in`）；读不出来 → `auth.state='unknown'`
  但**仍在线**（CLI 本身可用，谎报离线或谎报已登录都是错的）。
- 额度：**拿不到**。`rateLimits` 省略、能力位 false，口径写进 `rateLimitsNote`
  （会话内偶发的 `rate_limit_event` 帧只作 `raw` 透传，不据此推断账户额度）。
- 可用模型：CLI 没有枚举命令，`availableModels` 省略而不是凭猜列出一串。
- 版本低于 `verifiedRange`（默认 `>=2.1.0 <2.2.0`，依据 F001 记录的 2.1.274）→
  `AdapterRuntimeInfo.versionWarning` 显式告警，不自动降级协议。

## 已知偏差（相对冻结签名，均为如实记录）

1. **未 import `executor-shared` 的冻结类型**：本包冻结依赖只有 contracts + runner-local（只取类型与 runner 服务），另加无 `apply` 的库包
   host-tools-stub（F007 起宿主工具桩迁入该包，与 OpenCode 共用；裁决 #2）与 cli-detection（F033 D-015 起检测映射与版本解析迁入该包），
   故 `src/types.ts` **按字段镜像** `AdapterOpenInput` / `ExecutorSession` / `ExecutorAdapter`，
   共享层在 `register()` 处按结构类型接收。已用一次**临时**跨包 typecheck 验证过结构一致
   （把 `ClaudeCodeAdapter` / `ClaudeSession` 分别赋给共享层的 `ExecutorAdapter` /
   `ExecutorSession`，`tsc --noEmit -p tsconfig.json` 零错），该临时文件不入库。
2. **`apply()` 里对 `ctx.orkestRunner` / `ctx.orkestExecutors` 用了结构化取用**：不
   value-import 共享库实现（CLAUDE.md 静默失效清单第 5 条），注册面按最小结构声明。
3. **`Config.cliPath` 的优先级**：它作为 `detect()` 的 PATH 候选首选，`CLAUDE_BIN` 与 runner 的
   `cliPaths` 仍优先于它（候选顺序由 runner-local 决定：配置 → env → 候选名）。
4. **`open()` 不因版本告警拒绝启动**：`versionWarning` 只在 `probe()` / `runtimeInfo()` 暴露；
   事件流没有 warning kind，发 `error` 会被计成失败样本（与「告警不是拒绝」的语义冲突）。
5. **空 prompt 不起轮次**：`prompt === ''` 时只起会话（续接场景），不写空 user 帧。
6. **`--effort` 是对冻结参数清单的追加**：`AdapterOpenInput.effort` 有来源、CLI 2.1.274 有该
   flag，故接入；只在给定时出现。

## 测试

```sh
node --test "packages/executor-claude-code/tests/*.test.ts"
```

全部离线（假 runner + 真实形状的帧夹具），不消耗任何额度：

- `mapping.test.ts`（T020 / AC-002）：启动参数锁 + `--resume` / `--model` + 帧映射 + 状态序列 + 时序戳。
- `turn-control.test.ts`（T021 / AC-006）：同轮注入、不在运行中立即拒绝（负例）、interrupt 与
  `aborted_streaming`、`queue_followup=false` 的原因。
- `approval.test.ts`（T022 / AC-007 / NFR-003）：审批转交与 allow/deny 应答、启动参数锁的负例、
  临时 HOME 下的 `permissions.allow` 影响、凭据与 `child_process` 源码扫描。
- `account.test.ts`（T023 / FR-009）：登录态来自 CLI 输出、额度 unknown + 口径、缺 CLI 离线且不
  影响另一 adapter、`open()` 的结构化失败（离线 / 未分类异常落 protocol 且保留原文）、版本告警。
- `plugin.test.ts`（T020 / IR-001）：插件行身份、`apply()` 注册与 `ctx.effect` 注销、注册表缺失时 fail loud。
