/**
 * F033 T004（`FR-005` / `AC-005`）—— OpenCode 执行器对外 `probe()` / `runtimeInfo()` 输出的**行为基线**。
 *
 * D-015 要把 `detectionToProbe` / `detectionToRuntimeInfo` / `detectionFailure` / `failureClassOf` /
 * `formatVersion` / `parseVersion` / `satisfiesVersionRange` / `versionWarningFor` 从插件 `runner-local`
 * 迁到库包 `orkest-cli-detection`，本包（`profile.ts`）改 import。
 * 按 SOP §1「重构前先测行为基线」，迁移前在**未改代码**上写下并跑通这组断言；拆包后**同一组断言须全部通过**
 * （只允许随拆包改 import 路径），**不得为迁就实现改断言**。断言写的是期望值本身（字面量），不从被测函数反推。
 *
 * 构造方式：经 `createOpencodeAdapter`（插件行同一条装配路径）拿到对外适配器，runner 用 `support/fake-runner.ts`
 * 的 `FakeRunner`（`auth list` / `models` / `agent list` 回放真实固件，不起真实 CLI，静默失效 #1）；
 * `runner.detect` 换成 runner-local 真实的 `detectCli`（不在迁移清单里，留在 runner-local），只替换查找 / 版本探测
 * 通道与时钟——OpenCode 档案自己不算版本告警，告警来自 runner 的探测链路，基线须走生产中同一条链路。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'
import { detectCli } from '@qiaozhi/orkest-runner-local'
import type { CliDetection, CliSpec, RunResult } from '@qiaozhi/orkest-runner-local'

import { createOpencodeAdapter } from '../src/index.ts'
import { AUTH_SIGNED_OUT, FakeRunner } from './support/fake-runner.ts'

const OBSERVED_AT = 1_789_000_000_000
const CLI = '/usr/local/bin/opencode'

// `detectCli` 的候选顺序含 `OPENCODE_BIN` 环境变量：本机若设了它，离线原因里的候选清单会变，基线须与本机无关。
// 执行器级审批探测会把环境里的 `OPENCODE_CONFIG_CONTENT` 合并进注入：同样清掉，固定本机输入。
const saved = { bin: process.env['OPENCODE_BIN'], content: process.env['OPENCODE_CONFIG_CONTENT'] }
delete process.env['OPENCODE_BIN']
delete process.env['OPENCODE_CONFIG_CONTENT']
after(() => {
  if (saved.bin !== undefined) process.env['OPENCODE_BIN'] = saved.bin
  if (saved.content !== undefined) process.env['OPENCODE_CONFIG_CONTENT'] = saved.content
})

/** 真实 `detectCli`：`opencode` 解析到固定路径（`installed: false` 时一律找不到），`--version` 回 `versionLine`。 */
function realDetect(options: { installed: boolean; versionLine?: string }): (spec: CliSpec) => Promise<CliDetection> {
  return spec =>
    detectCli(
      {
        now: () => OBSERVED_AT,
        resolveExecutable: command => {
          if (options.installed && command === 'opencode') return Promise.resolve(CLI)
          return Promise.reject(new Error(`找不到 ${command}`))
        },
        run: (): Promise<RunResult> =>
          Promise.resolve({ code: 0, lines: [options.versionLine ?? ''], stderr: '', timedOut: false, truncated: false }),
      },
      spec,
    )
}

function adapterWith(options: { installed: boolean; versionLine?: string; signedIn?: boolean }): { runner: FakeRunner; adapter: ReturnType<typeof createOpencodeAdapter>['adapter'] } {
  const runner = new FakeRunner()
  if (options.signedIn === false) runner.auth = AUTH_SIGNED_OUT
  runner.detect = realDetect(options)
  return { runner, adapter: createOpencodeAdapter({ runner }).adapter }
}

const ONLINE_CAPABILITIES = {
  resume: true,
  stream_events: true,
  approvals: true,
  approvals_active: true,
  per_turn_model: true,
  per_turn_effort: true,
  structured_output: false,
  queue_followup: false,
  steer_followup: true,
  stop: true,
  rate_limits: false,
}

const STATIC_REASONS = {
  resume: '`session/resume` 在新进程接管（零重放，门前探针 P6 / P8）；未声明时退回 `session/load` 并整段丢弃重放',
  stream_events: '`session/update` 逐条映射为统一事件（文本 / 思考 / 工具 / 用量），未知种类走 raw',
  structured_output: 'OpenCode 不支持结构化输出：本适配器以 ACP 文本流交付，未接入结构化输出通道',
  steer_followup: '在飞时同会话再发 `session/prompt`：追加进入同一轮，两个请求返回同一份结果（R-001 D），只结算一次',
  queue_followup: 'OpenCode 不支持排队：ACP 只有阻塞式 `session/prompt`，在飞时再发一次是同轮引导而不是排队（真排队需 `opencode serve`，R-001 §6.3）',
  stop: '`session/cancel` 通知 → 在途 `session/prompt` 以 `stopReason: cancelled` 返回（R-001 E）',
  approvals: '`session/request_permission` 反向请求；进程级注入 bash / edit / webfetch / orkest_* = ask、task = deny 后生效（FR-004）',
  rate_limits: 'OpenCode 不支持额度查询：没有只读额度接口，拿不到就是 unknown',
  per_turn_model: '每轮之前经 `session/set_config_option`（configId = model）切换，T005 实测当场生效',
  per_turn_effort: '每轮之前经 `session/set_config_option`（category = thought_level）切换；可选值随模型而变，不在清单里即拒绝',
}

/**
 * 在线时 `approvals_active` 原因的固定部分（注入项 + 判据结论）。其后可能跟「本机放行、Orkest 未注入的权限项」，
 * 那一段由 agent list 固件内容决定，与 D-015 迁移的函数无关，故只锁前缀。
 */
const APPROVALS_REASON_PREFIX =
  '已注入 bash = ask、edit = ask、webfetch = ask、orkest_* = ask、task = deny（全局与每个 agent，带原 mode）；'
  + '5 个 primary agent 的 bash / edit 最终为 ask 或 deny、task 为 deny（agent list --pure 实测）'

const RATE_LIMITS_NOTE =
  'OpenCode 没有只读额度接口：探测阶段拿不到额度窗口，rate_limits 置 false（拿不到就是 unknown，不猜）；OpenCode 组合不产生 pause_until_quota'

const MISSING_REASON = 'missing_binary：opencode 的 CLI 不可用（候选："opencode"）；PATH="opencode"：找不到 opencode'

/** 在线 probe：除 `approvals_active` 的原因只锁前缀外，逐字段比对。 */
function assertOnlineProbe(probe: Awaited<ReturnType<ReturnType<typeof adapterWith>['adapter']['probe']>>): void {
  const { approvals_active: approvalsReason, ...staticReasons } = probe.reasons
  assert.deepEqual({ ...probe, reasons: staticReasons }, {
    executorId: 'opencode',
    state: 'online',
    capabilities: ONLINE_CAPABILITIES,
    reasons: STATIC_REASONS,
    observedAt: OBSERVED_AT,
  })
  assert.ok(
    (approvalsReason ?? '').startsWith(APPROVALS_REASON_PREFIX),
    `approvals_active 原因前缀不符：${String(approvalsReason)}`,
  )
}

/** 离线 probe：能力位照报声明值（approvals_active 落 false），原因写明离线。 */
function offlineProbe(reason: string): unknown {
  return {
    executorId: 'opencode',
    state: 'offline',
    offlineReason: reason,
    capabilities: { ...ONLINE_CAPABILITIES, approvals_active: false },
    reasons: { ...STATIC_REASONS, approvals_active: `离线（${reason}）：approvals_active 按 false 处理` },
    observedAt: OBSERVED_AT,
  }
}

test('baseline: 在线（1.18.35，在已验证范围内）→ probe 带全部能力位与原因，runtimeInfo 带路径 / 版本 / 登录 / 模型', async () => {
  const { adapter } = adapterWith({ installed: true, versionLine: '1.18.35' })

  const probe = await adapter.probe()
  assertOnlineProbe(probe)

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'opencode',
    runtimeId: 'local',
    state: 'online',
    cliPath: CLI,
    cliVersion: '1.18.35',
    auth: { mode: 'api_key', state: 'signed_in' },
    rateLimitsNote: RATE_LIMITS_NOTE,
    availableModels: ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3'],
    // F033 T049（FR-016）有意追加的契约字段：目录读到即 verified（D-015 拆包已完成，口径变更而非迁就实现）。
    catalog: { state: 'verified' },
    // F040 UX-001 有意追加的契约字段：深度目录可按需重读（界面据此给「不准？」）。
    modelEffortsRefreshable: true,
    // F014 T017（FR-012）：生效审批面的结构化事实（与 approvals_active 原因同一份 agent list 实录）。
    approvalSurface: {
      injected: ['bash = ask', 'edit = ask', 'webfetch = ask', 'orkest_* = ask', 'task = deny'],
      locallyAllowed: ['其余未单列的权限（*）', 'question', 'plan_enter', 'read', 'plan_exit'],
      note: '成员以 opencode acp --pure 拉起，不加载用户插件',
    },
    observedAt: OBSERVED_AT,
  })
})

test('baseline: 缺二进制 → probe 离线（offlineReason 首段 missing_binary），runtimeInfo 离线带同一原因', async () => {
  const { runner, adapter } = adapterWith({ installed: false })

  const probe = await adapter.probe()
  assert.deepEqual(probe, offlineProbe(MISSING_REASON))

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'opencode',
    runtimeId: 'local',
    state: 'offline',
    reason: MISSING_REASON,
    observedAt: OBSERVED_AT,
  })
  assert.equal(runner.runs.length, 0, '离线时不跑登录态 / 模型 / agent list')
})

test('baseline: 缺二进制时 open() 在启动前以 missing_binary 结构化拒绝（detectionFailure 的出口）', async () => {
  const { runner, adapter } = adapterWith({ installed: false })
  await assert.rejects(adapter.open({ executionId: 'exec-baseline', workspace: '/tmp', prompt: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'missing_binary')
    assert.equal(error.message, MISSING_REASON)
    return true
  })
  assert.equal(runner.spawns.length, 0)
})

test('baseline: 未登录 → probe / runtimeInfo 离线，原因首段 not_signed_in', async () => {
  const { adapter } = adapterWith({ installed: true, versionLine: '1.18.35', signedIn: false })
  const reason = 'not_signed_in：opencode auth list 没有任何凭据（/usr/local/bin/opencode）'

  const probe = await adapter.probe()
  assert.deepEqual(probe, offlineProbe(reason))

  const info = await adapter.runtimeInfo(probe)
  assert.deepEqual(info, {
    executorId: 'opencode',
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

test('baseline: 版本低于已验证范围（1.18.30）→ 离线、incompatible_version，原因写明版本（F040 FR-001 有意收紧：原为「仍在线 + 告警」）', async () => {
  const { runner, adapter } = adapterWith({ installed: true, versionLine: 'opencode 1.18.30' })

  const probe = await adapter.probe()
  assert.equal(probe.state, 'offline')
  const reason = 'incompatible_version：不支持的 OpenCode 版本 1.18.30：低于 1.x 的已验证下限 1.18.34（隔离前提未在该版本验证），拒绝启动（/usr/local/bin/opencode）'
  assert.equal(probe.offlineReason, reason)
  assert.equal(runner.runs.length, 0, '不支持的版本不跑任何子命令')

  const info = await adapter.runtimeInfo(probe)
  assert.equal(info.state, 'offline')
  await assert.rejects(adapter.open({ executionId: 'exec-baseline-3', workspace: '/tmp', prompt: 'x' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'incompatible_version')
    assert.equal(error.message, reason)
    return true
  })
})
