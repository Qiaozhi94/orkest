/**
 * T102 / T103 / T104（claude 部分）— 真实 CLI 冒烟，**断言目标是产品包**
 * `@qiaozhi/orkest-executor-claude-code`（F001 的 spike 断言在 T109 退役）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/claude.test.ts`
 *
 * 额外锁死一条 F001 的实测教训（E-03）：启动参数必须同时含
 * `--permission-mode default`、`--permission-prompt-tool stdio` 与 `--verbose`，
 * 否则 CLI 会**静默自动拒绝**工具调用（不报错、不产生审批请求）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createClaudeAdapter } from '@qiaozhi/orkest-executor-claude-code'
import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorAdapter, ExecutorSession } from '@qiaozhi/orkest-executor-shared'

import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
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

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : undefined)
const WORKSPACE = mkdtempSync(join(tmpdir(), 'claude-f002-smoke-'))
// BUG-20261130001：模块加载即建工作区（门控跳过时也建），跑完删掉，不在 /tmp 累积。
after(() => { rmSync(WORKSPACE, { recursive: true, force: true }) })
const BASIC_PROMPT = '只回答两个字：你好。不要使用任何工具。'

let env: SmokeEnv | undefined
let adapter: ExecutorAdapter | undefined
let probe: AdapterProbe | undefined
let basic: RunEvidence | undefined
let basicError: unknown

before(async () => {
  if (SKIP !== undefined) return
  env = makeRunner('local-smoke-claude')
  const created = createClaudeAdapter({ runner: env.runner })
  adapter = created
  try {
    const detected = await created.probe()
    probe = detected
    if (detected.state === 'offline') return
    const session = await created.open({ executionId: 'smoke-claude-basic', workspace: WORKSPACE, prompt: BASIC_PROMPT })
    const events = await collect(session, { timeoutMs: 240_000, until: turnFinished })
    basic = evidenceOf(events)
    await session.dispose()
  } catch (error) {
    basicError = error
  }
}, { timeout: 600_000 })

/** 统一的跳过判定：未开启 / CLI 离线都写明原因。 */
function skipReason(): string | undefined {
  if (SKIP !== undefined) return SKIP
  if (probe === undefined) return 'CLI 探测未完成（前置阶段异常，见下一条用例）'
  if (probe.state === 'offline') return `claude 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  return undefined
}

test('T102：CLI 存在时有明确结论；不存在 / 未登录时跳过并说明原因', (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(basic !== undefined || basicError !== undefined, 'scenario 必须给出结果或可诊断错误')
})

test('T102 / AC-002：一轮执行产出统一事件流（文本 + 轮次终态 + 首响分段）', (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  if (basicError !== undefined) throw basicError
  assert.ok(basic)
  assert.equal(basic.allEventsUnified, true, '不得有原生帧泄漏进事件流')
  assert.equal(verdict(basic.visibleKinds.includes('text')), '成立', `可见事件种类=${basic.visibleKinds.join(',')}`)
  assert.equal(verdict(basic.turnCompleted), '成立', `终态必须由 turn_completed 给出（events=${String(basic.events.length)}）`)
  assert.equal(verdict(segmentsAvailable(basic)), '成立', '执行器层首响分段必须可得（starting/ready/首个可见事件）')
})

test('T102 / FR-003：探测给出登录态与能力位；排队位恒 false 且原因可读', (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(probe)
  assert.equal(verdict(probe.state === 'online'), '成立')
  assert.equal(verdict(probe.capabilities.steer_followup === true), '成立', 'claude 的追加是同轮注入')
  assert.equal(verdict(probe.capabilities.queue_followup === false), '成立', 'claude 没有排队方法')
  assert.match(probe.reasons.queue_followup ?? '', /排队|注入|入队/u, '能力位理由必须可读')
})

test('T103 / FR-007：运行中同轮注入式追加；轮次结束后立即结构化拒绝', async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter)
  const session: ExecutorSession = await adapter.open({
    executionId: 'smoke-claude-steer',
    workspace: WORKSPACE,
    prompt: '请先用 Bash 工具运行 `sleep 12`，然后用一句话总结你做了什么。',
  })
  try {
    const beforeSteer = await collect(session, {
      timeoutMs: 90_000,
      // 轮次先死（额度 / 后端）时也要退出等待（检视 F002-CODE-024）
      until: events => events.some(event => event.kind === 'tool_use' || event.kind === 'text') || turnSettled(events),
    })
    const earlyBlocked = environmentBlocked(evidenceOf(beforeSteer))
    if (earlyBlocked !== undefined) return t.skip(earlyBlocked)
    assert.ok(beforeSteer.length > 0, '引导前必须已经跑起来')
    await session.steer('补充一句：请在总结里带上“已收到引导”四个字。')
    const afterSteer = await collect(session, { timeoutMs: 180_000, until: turnFinished })
    const evidence = evidenceOf([...beforeSteer, ...afterSteer])
    assert.equal(verdict(evidence.turnCompleted), '成立', '注入后本轮仍应正常结束')
    assert.equal(verdict(evidence.errors.length === 0), '成立', `不得有错误事件：${evidence.errors.join('; ')}`)
    await assert.rejects(() => session.steer('轮次已结束后的追加'), /不可引导|没有在飞|not_deliverable|轮次/u)
  } finally {
    await session.dispose()
  }
})

test('T103 / FR-007：停止落到 aborted_streaming 终态', async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter)
  const session = await adapter.open({
    executionId: 'smoke-claude-stop',
    workspace: WORKSPACE,
    prompt: '请先用 Bash 工具运行 `sleep 20`，然后总结。',
  })
  try {
    // 同 codex 侧：门落在「轮次真的在飞」上，否则会被 status:starting 提前放行（T103 实测教训）。
    await collect(session, {
      timeoutMs: 60_000,
      until: events => events.some(event =>
        (event.kind === 'status' && (event as { state: string }).state === 'running') ||
        event.kind === 'text' || event.kind === 'thinking' || event.kind === 'tool_use'),
    })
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

test('T104 / AC-007：审批转交与应答（allow 名单外的命令必须来问，放行后真的执行）', async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const reason = skipReason()
  if (reason !== undefined) return t.skip(reason)
  assert.ok(adapter && probe)
  if (probe.capabilities.approvals_active !== true) {
    return t.skip(`本机 approvals_active=false：${probe.reasons.approvals_active ?? '未给原因'}（不计为通过）`)
  }
  // 实测结论（2026-09-21，直接跑 CLI 复核过）：default 模式 + `--permission-prompt-tool stdio` 下，
  // allow 名单**外**的命令会向宿主发 `can_use_tool`；名单内（如 Write / sleep）不会。
  // 因此探针用一个必然不在名单里的命令，并以「文件真的被删掉」作为应答生效的物证。
  const victim = join(WORKSPACE, 'claude-approval-victim.txt')
  writeFileSync(victim, 'delete me')
  const session: ExecutorSession = await adapter.open({
    executionId: 'smoke-claude-approval',
    workspace: WORKSPACE,
    prompt: `Use the Bash tool to run exactly this command: rm -f ${victim}`,
  })
  try {
    const events = await collect(session, {
      timeoutMs: 180_000,
      until: collected => collected.some(event => event.kind === 'approval_request') || turnFinished(collected),
    })
    const approvals = events.filter(
      (event): event is Extract<ExecutorEvent, { kind: 'approval_request' }> => event.kind === 'approval_request',
    )
    if (approvals.length === 0) {
      await session.dispose()
      return t.skip(
        `allow 名单外的命令仍未产生审批请求：${evidenceOf(events).errors.join(' | ') || '无错误事件'}；`
        + '记未验证，不计为通过',
      )
    }
    const first = approvals[0]
    assert.ok(first)
    assert.equal(first.approvalKind, 'command_execution', 'Bash 审批必须归一到 command_execution')
    await session.approve({ requestId: first.requestId, decision: 'allow' })
    await collect(session, { timeoutMs: 120_000, until: turnFinished })
    assert.equal(existsSync(victim), false, '放行后命令必须真的执行（以文件被删掉为物证，不看「没报错」）')
  } finally {
    await session.dispose()
  }
})
