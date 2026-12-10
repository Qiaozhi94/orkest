/**
 * F033 T004（`FR-005` / `AC-005`）—— codex 执行器对外 `probe()` / `runtimeInfo()` 输出的**行为基线**。
 *
 * D-015 要把 `detectionToProbe` / `detectionToRuntimeInfo` / `detectionFailure` / `failureClassOf` /
 * `formatVersion` / `parseVersion` / `satisfiesVersionRange` / `versionWarningFor` 从插件 `runner-local`
 * 迁到库包 `orkest-cli-detection`，本包（`adapter.ts` / `capabilities.ts` / `detect.ts`）改 import。
 * 按 SOP §1「重构前先测行为基线」，迁移前在**未改代码**上写下并跑通这组断言；拆包后**同一组断言须全部通过**
 * （只允许随拆包改 import 路径），**不得为迁就实现改断言**。断言写的是期望值本身（字面量），不从被测函数反推。
 *
 * 构造方式：沿用 `support.ts` 的 `FakeRunner`（不起真实 CLI、不 spawn 真进程，静默失效 #1）；PATH 探测分支把
 * `runner.detect` 换成 runner-local 真实的 `detectCli`（`detectCli` 不在迁移清单里，留在 runner-local），
 * 只替换它的查找 / 版本探测通道与时钟，这样版本告警与离线原因走的是生产中同一条链路。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { detectCli } from '@qiaozhi/orkest-runner-local'
import type { CliDetection, CliSpec, RunResult } from '@qiaozhi/orkest-runner-local'

import { createCodexAdapter } from '../src/index.ts'
import { FakeRunner, waitUntil } from './support.ts'

const OBSERVED_AT = 1_789_000_000_000

// `detectCli` 的候选顺序含 `CODEX_BIN` 环境变量：本机若设了它，离线原因里的候选清单会变，基线须与本机无关。
const savedBin = process.env['CODEX_BIN']
delete process.env['CODEX_BIN']
after(() => {
  if (savedBin !== undefined) process.env['CODEX_BIN'] = savedBin
})

/** 真实 `detectCli`：`codex` 解析到固定路径（`installed: false` 时一律找不到），`--version` 回 `versionLine`。 */
function realDetect(options: { installed: boolean; versionLine?: string }): (spec: CliSpec) => Promise<CliDetection> {
  return spec =>
    detectCli(
      {
        now: () => OBSERVED_AT,
        resolveExecutable: command => {
          if (options.installed && command === 'codex') return Promise.resolve('/opt/codex/bin/codex')
          return Promise.reject(new Error(`找不到 ${command}`))
        },
        run: (): Promise<RunResult> =>
          Promise.resolve({ code: 0, lines: [options.versionLine ?? ''], stderr: '', timedOut: false, truncated: false }),
      },
      spec,
    )
}

/** PATH 探测分支的适配器。 */
function pathAdapter(options: { installed: boolean; versionLine?: string }): { runner: FakeRunner; adapter: ReturnType<typeof createCodexAdapter> } {
  const runner = new FakeRunner()
  runner.detect = realDetect(options)
  return { runner, adapter: createCodexAdapter({ runner }) }
}

/** 显式 `observedAt` 取 `Date.now()`、不可注入：断言它是数，再把它从对象里拿掉比对其余字段。 */
/**
 * F014 T008：在线时运行时信息带 `rateLimitsObservedAt`（`account/rateLimits/read` 返回的时刻，随运行时变化）。
 * 基线只断言它是本次调用期间的时刻，其余字段仍逐字比对。
 */
function withoutRateLimitsObservedAt<T extends { rateLimitsObservedAt?: number }>(value: T, since: number): Omit<T, 'rateLimitsObservedAt'> {
  assert.ok(typeof value.rateLimitsObservedAt === 'number' && value.rateLimitsObservedAt >= since && value.rateLimitsObservedAt <= Date.now(), 'rateLimitsObservedAt 是本次读取的时刻')
  const { rateLimitsObservedAt, ...rest } = value
  void rateLimitsObservedAt
  return rest
}

function withoutObservedAt<T extends { observedAt: number }>(value: T): Omit<T, 'observedAt'> {
  assert.equal(typeof value.observedAt, 'number')
  const { observedAt, ...rest } = value
  void observedAt
  return rest
}

const ONLINE_CAPABILITIES = {
  resume: true,
  stream_events: true,
  steer_followup: true,
  queue_followup: false,
  stop: true,
  approvals: true,
  approvals_active: false,
  rate_limits: true,
  per_turn_model: true,
  per_turn_effort: true,
  structured_output: false,
}

const ONLINE_REASONS = {
  resume: 'thread/resume：新进程可续接同一 thread（0.154.0 协议方法 + F001 实测）',
  stream_events: 'item/* 通知：agentMessage / reasoning 的 delta 与工具项 item/started|completed（F001 实测）',
  steer_followup: 'turn/steer（必须带 expectedTurnId）：活动轮次内的引导追加（F001 实测）',
  queue_followup:
    'app-server 无入队方法，只有 turn/steer：活动轮次中 turn/start 只返回当前 turn id，也不产生 thread/queue/changed（0.154.0 实测）',
  stop: 'turn/interrupt{threadId, turnId}：停止当前轮（F001 实测）',
  approvals: 'item/commandExecution|fileChange|permissions/requestApproval 三类服务端请求（0.154.0 schema + F001 T033 实测）',
  rate_limits: 'account/rateLimits/read 返回 primary / secondary 窗口（0.154.0 schema）',
  per_turn_model: 'turn/start.model：按次覆盖模型（0.154.0 schema）',
  per_turn_effort: 'turn/start.effort：按次覆盖推理深度（0.154.0 schema）',
  structured_output:
    '协议有 turn/start.outputSchema，但本适配器 v0.1 未透出该入口（AdapterOpenInput 无 outputSchema 字段），按未支持置位',
  // F018 T018 有意改动：审批策略按任务审批档逐轮下发，适配器级选项不再决定成员策略；本位按缺省档（标准）评估并写明。
  approvals_active:
    '本适配器在缺省档将发送的参数（approvalPolicy=on-request、sandbox=workspace-write）：on-request 由模型决定何时请求审批，本机是否真的会产生审批请求判定不出来，按 false 处理（不猜；协议支持见 approvals 位）；' +
    'approvalPolicy 按任务审批档逐轮下发（严格档 untrusted、标准 / 自动档 on-request，三档都显式 approvalsReviewer=user），本位按缺省档（标准）评估：严格档的成员非可信命令一律先问',
}

const ACCOUNT_EXTRAS = {
  auth: { mode: 'cli_login', state: 'signed_in' },
  rateLimits: [
    { label: '5h', usedPercent: 1, resetsAt: 1789832326000 },
    { label: 'weekly(7d)', usedPercent: 0, resetsAt: 1790419126000 },
  ],
  rateLimitsNote: 'account/rateLimits/read：窗口口径随 codex 报告（primary / secondary，resetsAt 已由秒换算为毫秒），不做二次推断',
  availableModels: ['gpt-5.6-sol', 'gpt-5.6-terra'],
  // F033 T049（FR-016）有意追加的契约字段：目录读到即 verified。D-015 拆包已完成，这是口径变更而非迁就实现。
  catalog: { state: 'verified' },
}

const MISSING_REASON =
  'missing_binary：codex 的 CLI 不可用（候选："codex"）；PATH="codex"：找不到 codex'

// ------------------------------------------------ PATH 探测分支

test('baseline: 在线（0.157.1，在已验证范围内）→ probe 带全部能力位与原因，runtimeInfo 带路径 / 版本 / 账户 / 模型', async () => {
  const { runner, adapter } = pathAdapter({ installed: true, versionLine: 'codex-cli 0.157.1' })

  const probe = await adapter.probe()
  assert.deepEqual(probe, {
    executorId: 'codex',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: ONLINE_REASONS,
    observedAt: OBSERVED_AT,
  })

  const since = Date.now()
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info.state === 'online' ? withoutRateLimitsObservedAt(info, since) : info, {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'online',
    cliPath: '/opt/codex/bin/codex',
    cliVersion: '0.157.1',
    ...ACCOUNT_EXTRAS,
    observedAt: OBSERVED_AT,
  })
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '账户查询进程被回收')
})

test('baseline: 缺二进制 → probe 离线（offlineReason 首段 missing_binary、不报任何能力位），runtimeInfo 离线带同一原因', async () => {
  const { runner, adapter } = pathAdapter({ installed: false })

  const probe = await adapter.probe()
  assert.deepEqual(probe, {
    executorId: 'codex',
    state: 'offline',
    offlineReason: MISSING_REASON,
    capabilities: {},
    reasons: {},
    observedAt: OBSERVED_AT,
  })

  const since = Date.now()
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info.state === 'online' ? withoutRateLimitsObservedAt(info, since) : info, {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'offline',
    reason: MISSING_REASON,
    observedAt: OBSERVED_AT,
  })
  assert.equal(runner.servers.length, 0, '离线时不得拉起任何进程')
})

test('baseline: 缺二进制时 open() 在启动前以 missing_binary 结构化拒绝（failureClassOf 的出口）', async () => {
  const { runner, adapter } = pathAdapter({ installed: false })
  await assert.rejects(adapter.open({ executionId: 'exec-baseline', workspace: '/tmp', prompt: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'missing_binary')
    assert.equal(error.message, MISSING_REASON)
    return true
  })
  assert.equal(runner.servers.length, 0)
})

test('baseline: 版本低于已验证范围（0.140.0）→ 仍在线，runtimeInfo.versionWarning 为完整 incompatible_version 文案', async () => {
  const { runner, adapter } = pathAdapter({ installed: true, versionLine: 'codex-cli 0.140.0' })

  const probe = await adapter.probe()
  assert.deepEqual(probe, {
    executorId: 'codex',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: ONLINE_REASONS,
    observedAt: OBSERVED_AT,
  })

  const since = Date.now()
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info.state === 'online' ? withoutRateLimitsObservedAt(info, since) : info, {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'online',
    cliPath: '/opt/codex/bin/codex',
    cliVersion: '0.140.0',
    versionWarning:
      'incompatible_version：codex 版本 0.140.0 不在已验证范围 >=0.150.0 <0.200.0 内；仍按该 CLI 自身协议运行，但结论未经本仓验证',
    ...ACCOUNT_EXTRAS,
    observedAt: OBSERVED_AT,
  })
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '账户查询进程被回收')
})

// ------------------------------------------------ 显式 cliPath 分支（detect.ts 自己解析版本：parseVersion / formatVersion / versionWarningFor）

test('baseline: 显式 cliPath 在线 → 版本归一化为 x.y.z、cliPath 为显式路径', async () => {
  const runner = new FakeRunner()
  runner.runResult = { code: 0, lines: ['', 'codex-cli 0.157'], stderr: '', timedOut: false, truncated: false }
  const adapter = createCodexAdapter({ runner, cliPath: '/custom/bin/codex' })

  const probe = await adapter.probe()
  assert.deepEqual(withoutObservedAt(probe), {
    executorId: 'codex',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: ONLINE_REASONS,
  })

  const since = Date.now()
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(withoutObservedAt(info.state === 'online' ? withoutRateLimitsObservedAt(info, since) : info), {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'online',
    cliPath: '/custom/bin/codex',
    cliVersion: '0.157.0',
    ...ACCOUNT_EXTRAS,
  })
  assert.deepEqual(runner.runSpecs[0]?.argv, ['/custom/bin/codex', '--version'])
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '账户查询进程被回收')
})

test('baseline: 显式 cliPath 版本低于已验证范围 → versionWarning 为完整 incompatible_version 文案', async () => {
  const runner = new FakeRunner()
  runner.runResult = { code: 0, lines: ['codex-cli 0.120.3-beta.1'], stderr: '', timedOut: false, truncated: false }
  const adapter = createCodexAdapter({ runner, cliPath: '/custom/bin/codex' })

  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.state, 'online')
  assert.equal(info.cliVersion, '0.120.3-beta.1')
  assert.equal(
    info.versionWarning,
    'incompatible_version：codex 版本 0.120.3-beta.1 不在已验证范围 >=0.150.0 <0.200.0 内；仍按该 CLI 自身协议运行，但结论未经本仓验证',
  )
  const server = runner.last
  await waitUntil(() => server.terminated, 2000, '账户查询进程被回收')
})

test('baseline: 显式 cliPath 不可用（退出码 127）→ probe / runtimeInfo 离线，原因首段 missing_binary，不静默回退 PATH', async () => {
  const runner = new FakeRunner()
  runner.runResult = { code: 127, lines: [], stderr: 'no such file\n', timedOut: false, truncated: false }
  const adapter = createCodexAdapter({ runner, cliPath: '/nope/codex' })
  const reason = 'missing_binary：codex 的显式路径不可用（退出码 127）：/nope/codex；stderr：no such file'

  const probe = await adapter.probe()
  assert.deepEqual(withoutObservedAt(probe), {
    executorId: 'codex',
    state: 'offline',
    offlineReason: reason,
    capabilities: {},
    reasons: {},
  })

  const since = Date.now()
  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(withoutObservedAt(info.state === 'online' ? withoutRateLimitsObservedAt(info, since) : info), {
    executorId: 'codex',
    runtimeId: 'local',
    state: 'offline',
    reason,
  })
  assert.equal(runner.servers.length, 0)
})
