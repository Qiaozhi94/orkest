/**
 * F033 T004（`FR-005` / `AC-005`）—— claude-code 执行器对外 `probe()` / `runtimeInfo()` 输出的**行为基线**。
 *
 * D-015 要把 `detectionToProbe` / `detectionToRuntimeInfo` / `detectionFailure` / `failureClassOf` /
 * `formatVersion` / `parseVersion` / `satisfiesVersionRange` / `versionWarningFor` 从插件 `runner-local`
 * 迁到库包 `orkest-cli-detection`，本包（`adapter.ts` / `probe.ts`）改 import。
 * 按 SOP §1「重构前先测行为基线」，迁移前在**未改代码**上写下并跑通这组断言；拆包后**同一组断言须全部通过**
 * （只允许随拆包改 import 路径），**不得为迁就实现改断言**。断言写的是期望值本身（字面量），不从被测函数反推。
 *
 * 构造方式：沿用 `support/harness.ts` 的 `makeRunner` / `makeAdapter` / `withTempHome`（不起真实 CLI，静默失效 #1）；
 * `runner.detect` 换成 runner-local 真实的 `detectCli`（不在迁移清单里，留在 runner-local），只替换查找 / 版本探测
 * 通道与时钟——claude 适配器自己不算版本告警，告警来自 runner 的探测链路，基线须走生产中同一条链路。
 * `approvals_active` 的原因含 `~/.claude/settings.json` 的路径，用临时 HOME（allow 为空）固定本机输入。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { detectCli } from '@qiaozhi/orkest-runner-local'
import type { CliDetection, CliSpec, RunResult } from '@qiaozhi/orkest-runner-local'

import { makeAdapter, makeRunner, withTempHome } from './support/harness.ts'
import type { FakeRunner } from './support/harness.ts'

const OBSERVED_AT = 1_789_000_000_000
const CLI = '/usr/local/bin/claude'

// `detectCli` 的候选顺序含 `CLAUDE_BIN` 环境变量：本机若设了它，离线原因里的候选清单会变，基线须与本机无关。
const savedBin = process.env['CLAUDE_BIN']
delete process.env['CLAUDE_BIN']
let home: { home: string; restore: () => void }
before(() => {
  home = withTempHome([])
})
after(() => {
  home.restore()
  if (savedBin !== undefined) process.env['CLAUDE_BIN'] = savedBin
})

/** 真实 `detectCli`：适配器配置的 `cliPath` 解析到自身（`installed: false` 时一律找不到），`--version` 回 `versionLine`。 */
function realDetect(options: { installed: boolean; versionLine?: string }): (spec: CliSpec) => Promise<CliDetection> {
  return spec =>
    detectCli(
      {
        now: () => OBSERVED_AT,
        resolveExecutable: command => {
          if (options.installed && command === CLI) return Promise.resolve(CLI)
          return Promise.reject(new Error(`找不到 ${command}`))
        },
        run: (): Promise<RunResult> =>
          Promise.resolve({ code: 0, lines: [options.versionLine ?? ''], stderr: '', timedOut: false, truncated: false }),
      },
      spec,
    )
}

/** CLI 的 initialize 应答（可用模型 + 每模型可选深度的来源）。 */
const INIT_REPLY = JSON.stringify({
  type: 'control_response',
  response: {
    subtype: 'success',
    request_id: 'orkest-models',
    response: {
      models: [
        { value: 'default', displayName: 'Default (recommended)' },
        { value: 'opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { value: 'sonnet', supportsEffort: false },
      ],
    },
  },
})

/** 已登录、能答模型查询的 runner；探测走真实 `detectCli`。 */
function runnerWith(options: { installed: boolean; versionLine?: string; signedIn?: boolean }): FakeRunner {
  const runner = makeRunner()
  if (options.signedIn === false) {
    runner.replies.length = 0
    runner.replies.push({ argvHas: ['auth', 'status'], lines: [JSON.stringify({ loggedIn: false })] })
  }
  runner.replies.push({ argvHas: ['--input-format', 'stream-json'], lines: ['{"type":"system","subtype":"init"}', INIT_REPLY] })
  runner.detect = realDetect(options)
  return runner
}

const ONLINE_CAPABILITIES = {
  resume: true,
  stream_events: true,
  structured_output: false,
  steer_followup: true,
  queue_followup: false,
  stop: true,
  approvals: true,
  approvals_active: true,
  rate_limits: false,
  per_turn_model: false,
  per_turn_effort: false,
}

const STATIC_REASONS = {
  resume: 'CLI 支持 `--resume <session_id>` 续接既有会话：新进程恢复到同一 session_id（F001 T016 实测）',
  stream_events: '`--output-format stream-json` 逐行输出原生帧，映射为统一事件流（十种 kind 全覆盖，未知帧走 raw）',
  structured_output: '本适配器以 stream-json 文本流交付，未接入 `--json-schema`：CLI 有该选项不等于本适配器支持，故置 false',
  steer_followup:
    '运行中写 stdin 的 user 帧：CLI 在工具边界把它注入当前轮（同一 result 内一并作答，不新起一轮）——F001 T016 实测',
  queue_followup:
    'CLI 无排队方法：运行中写 stdin 是同一轮内注入（引导语义），不是排队；排队追加的正确落点在 Dispatch（ADR-0009 §5）',
  stop: '`control_request{subtype:"interrupt"}` → `result.terminal_reason=aborted_streaming`（F001 T016 实测）',
  approvals:
    '协议支持反向 `control_request{subtype:"can_use_tool"}`，需以 `--permission-mode default --permission-prompt-tool stdio` 启动',
  // F014 FR-007：rate_limits 的原因随额度读数变化，不再是静态句（在线未注入读取器 / 离线各一句，见下）。
  per_turn_model: '模型只在进程启动时经 `--model <id>` 下发，同一会话的续派换不了（带模型续派会被拒绝）：换模型请新起一次执行',
  per_turn_effort: '深度只在进程启动时经 `--effort <level>` 下发（CLI 实测接受 low/medium/high/xhigh/max），同一会话的续派换不了：换深度请新起一次执行',
}

function onlineApprovalsReason(): string {
  return (
    '启动参数已含 --permission-mode default --permission-prompt-tool stdio（据 buildClaudeArgs 的产物推导）；'
    + `本机 ${home.home}/.claude/settings.json 的 permissions.allow 为空：会触发审批的工具集合取本适配器声明的最小集`
    + '（Bash/Write/Edit/MultiEdit/NotebookEdit/WebFetch/WebSearch；CLI 未提供离线枚举工具的命令），这些工具仍会请求审批；'
    + '实测（2026-09-21）：default 模式下非 allow 名单内的命令会向宿主发出 can_use_tool 请求，'
    + '故只要 allow 面没有全覆盖，审批路径就是活的'
  )
}

// F014 FR-007：基线适配器不注入额度读取器（测试不碰真实凭据与网络），rate_limits 探测为 false。
const ONLINE_RATE_LIMITS_REASON = '本适配器实例未启用额度读取（未注入读取器）'
const OFFLINE_RATE_LIMITS_REASON = '离线：不读额度'

const RATE_LIMITS_NOTE =
  'Claude CLI 没有只读额度命令：额度经只读接口读取 5 小时 / 7 天窗口（F014，60 秒缓存）；'
  + '本适配器实例未注入读取器时不读，`rateLimits` 省略、能力位 `rate_limits` 置 false（拿不到就是 unknown，不猜）。'
  + '会话内偶发的 `rate_limit_event` 帧只作原始事件透传，不据此推断账户额度。'

const MISSING_REASON =
  'missing_binary：claude-code 的 CLI 不可用（候选："/usr/local/bin/claude"、"claude"）；'
  + 'PATH="/usr/local/bin/claude"：找不到 /usr/local/bin/claude；PATH="claude"：找不到 claude'

/** 离线时的 probe：能力位照报（approvals_active 落 false），原因写明离线。 */
function offlineProbe(reason: string): unknown {
  return {
    executorId: 'claude-code',
    state: 'offline',
    offlineReason: reason,
    capabilities: { ...ONLINE_CAPABILITIES, approvals_active: false },
    reasons: {
      ...STATIC_REASONS,
      rate_limits: OFFLINE_RATE_LIMITS_REASON,
      approvals_active: `离线（${reason}）：本机不可执行，approvals_active 按 false 处理（协议支持不等于本机启用）`,
    },
    observedAt: OBSERVED_AT,
  }
}

test('baseline: 在线（2.1.274，在已验证范围内）→ probe 带全部能力位与原因，runtimeInfo 带路径 / 版本 / 登录 / 模型 / 深度', async () => {
  const adapter = makeAdapter(runnerWith({ installed: true, versionLine: '2.1.274 (Claude Code)' }))

  const probe = await adapter.probe()
  assert.deepEqual(probe, {
    executorId: 'claude-code',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: { ...STATIC_REASONS, rate_limits: ONLINE_RATE_LIMITS_REASON, approvals_active: onlineApprovalsReason() },
    observedAt: OBSERVED_AT,
  })

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'claude-code',
    runtimeId: 'local',
    state: 'online',
    cliPath: CLI,
    cliVersion: '2.1.274',
    auth: { mode: 'cli_login', state: 'signed_in' },
    rateLimitsNote: RATE_LIMITS_NOTE,
    availableModels: ['opus', 'sonnet'],
    modelEfforts: { opus: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } },
    // F033 T049（FR-016）有意追加的契约字段：目录读到即 verified（D-015 拆包已完成，口径变更而非迁就实现）。
    catalog: { state: 'verified' },
    observedAt: OBSERVED_AT,
  })
})

test('baseline: 缺二进制 → probe 离线（offlineReason 首段 missing_binary），runtimeInfo 离线带同一原因', async () => {
  const runner = runnerWith({ installed: false })
  const adapter = makeAdapter(runner)

  const probe = await adapter.probe()
  assert.deepEqual(probe, offlineProbe(MISSING_REASON))

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'claude-code',
    runtimeId: 'local',
    state: 'offline',
    reason: MISSING_REASON,
    observedAt: OBSERVED_AT,
  })
  assert.equal(runner.runSpecs.length, 0, '离线时不跑登录态 / 模型查询')
})

test('baseline: 缺二进制时 open() 在启动前以 missing_binary 结构化拒绝（detectionFailure 的出口）', async () => {
  const runner = runnerWith({ installed: false })
  await assert.rejects(makeAdapter(runner).open({ executionId: 'exec-baseline', workspace: '/tmp', prompt: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'missing_binary')
    assert.equal(error.message, MISSING_REASON)
    return true
  })
  assert.equal(runner.spawnSpecs.length, 0)
})

test('baseline: 未登录 → probe / runtimeInfo 离线，原因首段 not_signed_in', async () => {
  const runner = runnerWith({ installed: true, versionLine: '2.1.274 (Claude Code)', signedIn: false })
  const adapter = makeAdapter(runner)
  const reason = 'not_signed_in：claude auth status 报告未登录（/usr/local/bin/claude）'

  const probe = await adapter.probe()
  assert.deepEqual(probe, offlineProbe(reason))

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'claude-code',
    runtimeId: 'local',
    state: 'offline',
    reason,
    observedAt: OBSERVED_AT,
  })
  await assert.rejects(adapter.open({ executionId: 'exec-baseline-2', workspace: '/tmp', prompt: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'not_signed_in')
    assert.equal(error.message, reason)
    return true
  })
})

test('baseline: 版本低于已验证范围（2.0.9）→ 仍在线，runtimeInfo.versionWarning 为完整 incompatible_version 文案', async () => {
  const adapter = makeAdapter(runnerWith({ installed: true, versionLine: '2.0.9 (Claude Code)' }))

  const probe = await adapter.probe()
  assert.deepEqual(probe, {
    executorId: 'claude-code',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: { ...STATIC_REASONS, rate_limits: ONLINE_RATE_LIMITS_REASON, approvals_active: onlineApprovalsReason() },
    observedAt: OBSERVED_AT,
  })

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'claude-code',
    runtimeId: 'local',
    state: 'online',
    cliPath: CLI,
    cliVersion: '2.0.9',
    versionWarning:
      'incompatible_version：claude-code 版本 2.0.9 不在已验证范围 >=2.1.0 <2.2.0 内；仍按该 CLI 自身协议运行，但结论未经本仓验证',
    auth: { mode: 'cli_login', state: 'signed_in' },
    rateLimitsNote: RATE_LIMITS_NOTE,
    availableModels: ['opus', 'sonnet'],
    modelEfforts: { opus: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } },
    // F033 T049（FR-016）有意追加的契约字段：目录读到即 verified（D-015 拆包已完成，口径变更而非迁就实现）。
    catalog: { state: 'verified' },
    observedAt: OBSERVED_AT,
  })
})
