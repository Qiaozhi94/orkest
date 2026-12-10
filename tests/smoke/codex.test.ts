/**
 * T101 / T103 / T104（codex 部分）— 真实 CLI 冒烟，**断言目标是产品包**
 * `@qiaozhi/orkest-executor-codex`（F001 的 spike 断言在 T109 退役）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/codex.test.ts`
 *
 * 语义（与 F001 一致，SOP §1「真实 CLI 验证」）：
 * - 未安装或未登录 → 明确 SKIP 并打印原因，**不计为通过**；
 * - verdict 一律由事件证据推导（`evidenceOf`），不得常量赋值；
 * - 失败样本（额度 / 登录失效）标为降级，不进健康基线。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createCodexAdapter } from '@qiaozhi/orkest-executor-codex'
import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorAdapter, ExecutorSession } from '@qiaozhi/orkest-executor-shared'

import {
  SMOKE_DISABLED_REASON,
  SMOKE_ENABLED,
  collect,
  environmentBlocked,
  evidenceOf,
  makeRunner,
  segmentsAvailable,
  turnFinished,
  turnSettled,
  verdict,
} from './f002-harness.ts'
import type { RunEvidence, SmokeEnv } from './f002-harness.ts'

const WORKSPACE = mkdtempSync(join(tmpdir(), 'codex-f002-smoke-'))
// BUG-20261130001：模块加载即建工作区（门控跳过时也建），跑完删掉，不在 /tmp 累积。
after(() => { rmSync(WORKSPACE, { recursive: true, force: true }) })
const BASIC_PROMPT = '只回答两个字：你好。不要使用任何工具。'
const LONG_PROMPT = '请先用 bash 工具运行 `sleep 12`，然后用一句话总结你做了什么。'

let env: SmokeEnv | undefined
let adapter: ExecutorAdapter | undefined
let probe: AdapterProbe | undefined
let basic: RunEvidence | undefined
let basicError: unknown

before(async () => {
  if (!SMOKE_ENABLED) return
  env = makeRunner('local-smoke-codex')
  const created = createCodexAdapter({ runner: env.runner })
  adapter = created
  try {
    const detected = await created.probe()
    probe = detected
    if (detected.state === 'offline') return
    const session = await created.open({ executionId: 'smoke-codex-basic', workspace: WORKSPACE, prompt: BASIC_PROMPT })
    const events = await collect(session, { timeoutMs: 240_000, until: turnFinished })
    basic = evidenceOf(events)
    await session.dispose()
  } catch (error) {
    basicError = error
  }
}, { timeout: 600_000 })

/** 统一的跳过判定：未开启 / CLI 离线都写明原因。 */
function skipReason(): string | undefined {
  if (!SMOKE_ENABLED) return SMOKE_DISABLED_REASON
  if (probe === undefined) return 'CLI 探测未完成（前置阶段异常，见下一条用例）'
  if (probe.state === 'offline') return `codex 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  return undefined
}

test('T101：CLI 存在时有明确结论；不存在时跳过并说明原因', (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(basic !== undefined || basicError !== undefined, 'scenario 必须给出结果或可诊断错误')
})

test('T101 / AC-001：一轮执行产出统一事件流（文本 + 轮次终态 + 首响分段）', (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  if (basicError !== undefined) throw basicError
  assert.ok(basic)
  const blocked = environmentBlocked(basic)
  if (blocked !== undefined) return t.skip(blocked)
  assert.equal(basic.allEventsUnified, true, '不得有原生帧泄漏进事件流')
  assert.equal(verdict(basic.visibleKinds.includes('text')), '成立', `可见事件种类=${basic.visibleKinds.join(',')}`)
  assert.equal(verdict(basic.turnCompleted), '成立', `终态必须由 turn_completed 给出（events=${String(basic.events.length)}）`)
  assert.equal(verdict(segmentsAvailable(basic)), '成立', '执行器层首响分段必须可得（starting/ready/首个可见事件）')
  assert.ok(basic.text.length > 0, '文本事件必须有内容')
})

test('T101 / FR-002：探测给出路径、版本与登录态；能力位带可读原因', (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(probe)
  assert.equal(verdict(probe.state === 'online'), '成立')
  assert.equal(verdict(probe.capabilities.queue_followup === false), '成立', 'codex 无排队方法，必须为 false')
  assert.match(probe.reasons.queue_followup ?? '', /steer|入队/u, '能力位理由必须可读')
  assert.equal(verdict(probe.capabilities.steer_followup === true), '成立')
})

test('T103 / FR-007：运行中引导追加立即投递；不可引导时立即结构化拒绝且不缓存', async (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter)
  const session: ExecutorSession = await adapter.open({
    executionId: 'smoke-codex-steer',
    workspace: WORKSPACE,
    prompt: LONG_PROMPT,
  })
  try {
    const beforeSteer = await collect(session, {
      timeoutMs: 90_000,
      // 轮次先死（额度 / 后端）时也要退出等待，否则要白等满 90 秒再红在 steer 上
      until: events => events.some(event => event.kind === 'text' || event.kind === 'tool_use') || turnSettled(events),
    })
    assert.ok(beforeSteer.length > 0, '引导前必须已经跑起来（否则测的不是运行中追加）')
    // **环境判据必须在动手之前**：额度耗尽时这一轮根本没跑起来，接着 steer 只会撞出
    // 「没有在飞轮次」——把环境问题报成产品缺陷（检视 F002-CODE-024）。
    const earlyBlocked = environmentBlocked(evidenceOf(beforeSteer))
    if (earlyBlocked !== undefined) return t.skip(earlyBlocked)
    await session.steer('补充一句：请在总结里带上“已收到引导”四个字。')
    const afterSteer = await collect(session, { timeoutMs: 180_000, until: turnFinished })
    const evidence = evidenceOf([...beforeSteer, ...afterSteer])
    const blocked = environmentBlocked(evidence)
    if (blocked !== undefined) return t.skip(blocked)
    assert.equal(verdict(evidence.turnCompleted), '成立', '引导后本轮仍应正常结束')
    assert.equal(verdict(evidence.errors.length === 0), '成立', `不得有错误事件：${evidence.errors.join('; ')}`)
    // 负例：不可引导的时机（轮次已结束）必须**立即**结构化拒绝，而不是缓存下来。
    await assert.rejects(() => session.steer('轮次已结束后的追加'), /不可引导|没有在飞|not_deliverable|turn/u)
  } finally {
    await session.dispose()
  }
})

test('T103 / FR-007：停止当前轮落到停止终态，且不留悬挂进程', async (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter)
  const session = await adapter.open({ executionId: 'smoke-codex-stop', workspace: WORKSPACE, prompt: LONG_PROMPT })
  try {
    // 门必须落在「轮次真的在飞」上：`events.length > 0` 会被我们自己发的 status:starting 命中，
    // 那时 CLI 侧轮次还不存在，测的就不是 J2 的「一轮进行中停止」（T103 实测教训）。
    const early = await collect(session, {
      timeoutMs: 60_000,
      until: events => events.some(event =>
        (event.kind === 'status' && (event as { state: string }).state === 'running') ||
        event.kind === 'text' || event.kind === 'thinking' || event.kind === 'tool_use'),
    })
    const blocked = environmentBlocked(evidenceOf(early))
    if (blocked !== undefined) return t.skip(blocked)
    await session.stop()
    const events = await collect(session, { timeoutMs: 120_000, until: turnFinished })
    const stopped = events.some(event =>
      event.kind === 'turn_completed' ||
      event.kind === 'error' ||
      (event.kind === 'status' && ['stopped', 'idle', 'exited'].includes((event as { state: string }).state)))
    assert.equal(verdict(stopped), '成立', `停止必须落终态，实际事件：${events.map(e => e.kind).join(',')}`)
  } finally {
    await session.dispose()
  }
})

test('T104 / AC-007：审批转交——本机不产生审批请求时明确跳过并说明', async (t) => {
  if (!SMOKE_ENABLED) return t.skip(SMOKE_DISABLED_REASON)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter && probe)
  if (probe.capabilities.approvals_active !== true) {
    return t.skip(`本机 approvals_active=false：${probe.reasons.approvals_active ?? '未给原因'}（审批转交由 claude 侧用例覆盖）`)
  }
  const session = await adapter.open({
    executionId: 'smoke-codex-approval',
    workspace: WORKSPACE,
    prompt: '请用 bash 运行 `echo approval-probe`，不要跳过工具调用。',
  })
  try {
    const events = await collect(session, {
      timeoutMs: 180_000,
      until: collected => collected.some(event => event.kind === 'approval_request') || turnFinished(collected),
    })
    const approvals = events.filter(
      (event): event is Extract<ExecutorEvent, { kind: 'approval_request' }> => event.kind === 'approval_request',
    )
    assert.equal(verdict(approvals.length > 0), '成立', 'approvals_active=true 时必须真的收到审批请求')
    const first = approvals[0]
    assert.ok(first)
    await session.approve({ requestId: first.requestId, decision: 'allow' })
    const rest = await collect(session, { timeoutMs: 120_000, until: turnFinished })
    const evidence = evidenceOf([...events, ...rest])
    assert.equal(verdict(evidence.turnCompleted || evidence.errors.length === 0), '成立', '应答后执行应继续或被明确拒绝')
  } finally {
    await session.dispose()
  }
})
