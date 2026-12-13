/**
 * T101–T104 的离线部分：冒烟夹具的**纯逻辑**必须可离线回归，否则「verdict 由证据推导」
 * 这句话本身没有被验证过（F001 检视 `verdict-not-derived-from-evidence`）。
 *
 * 需要真实 CLI 的部分在 `codex.test.ts` / `claude.test.ts`（`ORKEST_SMOKE=1` 才跑）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stampEvent } from '@qiaozhi/orkest-contracts'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { ensureProfile, patchOf } from '../../e2e/support/dsh.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { smokeCliSkip } from '../../e2e/support/smoke-cli-selection.ts'
import { missingCli } from './cli-presence.ts'
import { environmentBlocked, evidenceOf, segmentsAvailable, turnSettled, verdict } from './f002-harness.ts'

test('真实 Claude 暂停：混合 CLI 在探测前报告跳过，dsh 的真实执行器补丁保留 Codex', async () => {
  const reason = realClaudeSkip('claude-code')
  assert.match(reason ?? '', /等待用户明确开放/u)
  assert.equal(realClaudeSkip('claude'), reason)
  assert.equal(realClaudeSkip('codex'), undefined)
  assert.equal(await missingCli('codex', 'claude-code'), reason)
  const patch = patchOf('/test-root', { executors: 'real' })
  assert.match(patch, /- id: orkest-executor-codex\n/u)
  assert.doesNotMatch(patch, /- id: orkest-executor-claude-code\n/u)
  assert.throws(() => ensureProfile('unused', ['@qiaozhi/orkest-executor-claude-code']), /等待用户明确开放/u)
})

test('真实冒烟不挂停用的执行器，普通 E2E 与替身不受日用快照影响', t => {
  const original = process.env.ORKEST_SMOKE
  const selection = process.env.ORKEST_SMOKE_DISABLED_EXECUTORS
  t.after(() => {
    if (original === undefined) delete process.env.ORKEST_SMOKE
    else process.env.ORKEST_SMOKE = original
    if (selection === undefined) delete process.env.ORKEST_SMOKE_DISABLED_EXECUTORS
    else process.env.ORKEST_SMOKE_DISABLED_EXECUTORS = selection
  })
  process.env.ORKEST_SMOKE = '1'
  process.env.ORKEST_SMOKE_DISABLED_EXECUTORS = 'claude-code,zcode'
  const options = { executors: 'real', opencode: true, zcode: true } as const
  const smoke = patchOf('/test-root', options)
  assert.match(smoke, /- id: orkest-executor-codex\n/u)
  assert.match(smoke, /- id: orkest-executor-opencode\n/u)
  assert.doesNotMatch(smoke, /- id: orkest-executor-(zcode|claude-code)\n/u)
  assert.match(smokeCliSkip('zcode') ?? '', /已停用/u)
  assert.match(patchOf('/test-root', {}), /- id: orkest-e2e-fake-executor\n/u)

  delete process.env.ORKEST_SMOKE
  assert.match(patchOf('/test-root', options), /- id: orkest-executor-zcode\n/u)
  assert.equal(smokeCliSkip('zcode'), undefined)
})

const stream: readonly ExecutorEvent[] = [
  stampEvent({ kind: 'status', state: 'starting' }, 100, 5),
  stampEvent({ kind: 'status', state: 'ready', sessionId: 'thread-1' }, 120, 25),
  stampEvent({ kind: 'thinking', delta: '想一下' }, 130, 35),
  stampEvent({ kind: 'text', delta: '你' }, 140, 45),
  stampEvent({ kind: 'text', delta: '好' }, 145, 50),
  stampEvent({ kind: 'tool_use', callId: 'c1', name: 'shell', input: { cmd: 'ls' } }, 150, 55),
  stampEvent({ kind: 'tool_result', callId: 'c1', output: { stdout: 'x' } }, 160, 65),
  stampEvent({ kind: 'turn_completed', usage: { outputTokens: 3 } }, 170, 75),
  stampEvent({ kind: 'status', state: 'idle' }, 175, 80),
]

test('T101：证据由事件推导（文本拼接、工具计数、会话 id、首响 elapsedMs）', () => {
  const evidence = evidenceOf(stream)
  assert.equal(evidence.text, '你好')
  assert.equal(evidence.thinking, '想一下')
  assert.deepEqual(evidence.toolUses, [{ callId: 'c1', name: 'shell' }])
  assert.equal(evidence.toolResults, 1)
  assert.equal(evidence.turnCompleted, true)
  assert.deepEqual(evidence.usage, { outputTokens: 3 })
  assert.equal(evidence.cliSessionId, 'thread-1')
  assert.equal(evidence.firstVisibleElapsedMs, 35, '首个可见事件是 thinking（跳过 status/raw）')
  assert.equal(evidence.sawStarting, true)
  assert.equal(evidence.sawReady, true)
  assert.equal(evidence.allEventsUnified, true)
  assert.deepEqual(evidence.visibleKinds, ['thinking', 'text', 'tool_use', 'tool_result', 'turn_completed'])
})

test('T101：原生帧混进事件流必须被证据判出来（不得静默）', () => {
  const leaked = [...stream, { type: 'item.started', item: {} } as unknown as ExecutorEvent]
  assert.equal(evidenceOf(leaked).allEventsUnified, false)
})

test('T108：首响分段只有在 starting + ready + 首个可见事件齐备时才算可得', () => {
  assert.equal(segmentsAvailable(evidenceOf(stream)), true)
  const missingReady = stream.filter(event => !(event.kind === 'status' && event.state === 'ready'))
  assert.equal(segmentsAvailable(evidenceOf(missingReady)), false, '缺 ready 就没有分段，不得用常量凑')
  // 只留握手类 status：没有任何可见事件（口径与 F001 一致——tool_use 也算可见）
  const noVisible = stream.filter(event => event.kind === 'status')
  assert.equal(segmentsAvailable(evidenceOf(noVisible)), false)
})

test('T103：轮次终态判据覆盖 turn_completed / error / 终止类 status', () => {
  assert.equal(turnSettled([stampEvent({ kind: 'text', delta: 'x' }, 1, 1)]), false)
  assert.equal(turnSettled([stampEvent({ kind: 'turn_completed' }, 1, 1)]), true)
  assert.equal(turnSettled([stampEvent({ kind: 'error', code: 'protocol', message: 'x' }, 1, 1)]), true)
  assert.equal(turnSettled([stampEvent({ kind: 'status', state: 'stopped' }, 1, 1)]), true)
  assert.equal(turnSettled([stampEvent({ kind: 'status', state: 'running' }, 1, 1)]), false)
})

test('T101：环境阻塞判据只在「零可见内容 + 全部错误都是已知瞬态签名」时成立', () => {
  const transient: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'status', state: 'starting' }, 1, 1),
    stampEvent({ kind: 'error', code: 'responseStreamDisconnected', message: 'Reconnecting... 2/5' }, 2, 2),
  ]
  assert.match(environmentBlocked(evidenceOf(transient)) ?? '', /后端不可达/u)

  // 有内容就不算环境阻塞：拿它跳过会把真实缺陷一起放过。
  const withText = [...transient, stampEvent({ kind: 'text', delta: 'hi' }, 3, 3)]
  assert.equal(environmentBlocked(evidenceOf(withText)), undefined)

  // 非瞬态错误（协议错）绝不能被当成环境问题跳过。
  const protocolError: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'error', code: 'protocol', message: 'unexpected frame 0x1f' }, 1, 1),
  ]
  assert.equal(environmentBlocked(evidenceOf(protocolError)), undefined)
  assert.equal(environmentBlocked(undefined), undefined)
})

test('三值判定：没跑到必须是「未验证」，不得由「没报错」推出成立', () => {
  assert.equal(verdict(true), '成立')
  assert.equal(verdict(false), '不成立')
  assert.equal(verdict(undefined), '未验证')
})

/**
 * F002-CODE-024（检视 Round 4，由最终 ci:local 抓到）：**额度耗尽也是环境阻塞**。
 *
 * 真机复现：codex 账号当日额度用尽，CLI 直接回
 * `usageLimitExceeded: You've hit your usage limit…`，适配器如实转成 error 事件并关轮。
 * 但判据只认「后端不可达」那几条瞬态签名，且一见到 `turn_completed` 就直接返回 undefined
 * ——于是一次**纯环境失败**被报成产品失败，最终门禁整条红掉。
 *
 * 这与项目既有纪律相反：未安装 / 未登录 / 额度耗尽一律「明确跳过并写明原因，不计为通过」。
 */
test('F002-CODE-024：额度耗尽必须判为环境阻塞（哪怕轮次正常关闭）', () => {
  const quotaExhausted: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'status', state: 'starting' }, 1, 1),
    stampEvent({ kind: 'status', state: 'ready' }, 2, 2),
    stampEvent({
      kind: 'error',
      code: 'usageLimitExceeded',
      message: 'You’ve hit your usage limit. Upgrade to Pro … try again at 9:14 PM.',
    }, 3, 3),
    stampEvent({ kind: 'turn_completed' }, 4, 4),
  ]
  const blocked = environmentBlocked(evidenceOf(quotaExhausted))
  assert.match(blocked ?? '', /额度|usage limit/iu, '必须写明是额度耗尽，而不是笼统的「不可达」')
  assert.match(blocked ?? '', /不计为通过/u, '跳过的同时必须写明不计为通过')
})

test('F002-CODE-024：未登录同样是环境阻塞，但协议错与「有内容」仍不得被跳过', () => {
  const notSignedIn: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'error', code: 'not_signed_in', message: 'Not signed in. Run `codex login`.' }, 1, 1),
    stampEvent({ kind: 'turn_completed' }, 2, 2),
  ]
  assert.notEqual(environmentBlocked(evidenceOf(notSignedIn)), undefined)

  // 额度错误 + 真实内容：说明这一轮其实跑起来了，不能拿环境当借口跳过
  const quotaButAlsoText: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'text', delta: '你好' }, 1, 1),
    stampEvent({ kind: 'error', code: 'usageLimitExceeded', message: 'usage limit' }, 2, 2),
    stampEvent({ kind: 'turn_completed' }, 3, 3),
  ]
  assert.equal(environmentBlocked(evidenceOf(quotaButAlsoText)), undefined)

  // 协议错 + 轮次关闭：仍然是产品缺陷，必须红
  const protocolWithTurn: readonly ExecutorEvent[] = [
    stampEvent({ kind: 'error', code: 'protocol', message: 'unexpected frame 0x1f' }, 1, 1),
    stampEvent({ kind: 'turn_completed' }, 2, 2),
  ]
  assert.equal(environmentBlocked(evidenceOf(protocolWithTurn)), undefined)
})
