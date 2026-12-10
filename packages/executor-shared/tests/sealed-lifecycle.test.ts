/**
 * F005 T031 / FR-007 / AC-006 / NFR-003 — 一次性封闭执行 `runSealed`（design §4「封闭执行的生命周期」、DQ-014 / DQ-024）。
 *
 * 锁住：不经 start / continue——不建 dsh 会话、不绑日志、不登记所有权；每次一个新建的空临时 cwd，进程释放后删除；
 * `recommend` 调用同步交回调用方（盖会话内序号、不盖 executionId）；首轮终态 → completed、超时 → timeout、
 * 封闭建立 / 核验失败或运行期越界 → sealed_failed（不降级执行）、进程先退出 → interrupted。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'

import { ExecutorServiceError, type HostToolCall, type HostToolSpec } from '@qiaozhi/orkest-contracts'

import { SEALED_VIOLATION_CODE } from '../src/index.ts'
import type { AdapterSealedOpenInput } from '../src/types.ts'
import { fakeAdapter, fakeSession, makeRegistry } from './support/registry-harness.ts'

const RECOMMEND: HostToolSpec = { name: 'recommend', description: '给出推荐', inputSchema: { type: 'object', additionalProperties: false } }

/** 带 `openSealed` 的假适配器：记录入参，按剧本在事件流里发事件。 */
function sealedAdapter(script: (session: ReturnType<typeof fakeSession>, input: AdapterSealedOpenInput) => void, options: { openThrows?: unknown } = {}) {
  const session = fakeSession('claude-code')
  const inputs: AdapterSealedOpenInput[] = []
  const adapter = Object.assign(fakeAdapter({ session }), {
    async openSealed(input: AdapterSealedOpenInput) {
      inputs.push(input)
      if (options.openThrows !== undefined) throw options.openThrows
      assert.ok(existsSync(input.workspace), '拉起时临时 cwd 必须已存在')
      assert.deepEqual(readdirSync(input.workspace), [], '临时 cwd 必须是空的')
      queueMicrotask(() => { script(session, input) })
      return session
    },
  })
  return { adapter, session, inputs }
}

const at = { at: 1, elapsedMs: 0 }
const request = (onHostToolCall: (call: HostToolCall) => Promise<{ ok: true; text: string }>, timeoutMs = 1_000) => ({
  executorId: 'codex', prompt: '给出下一步推荐', hostTools: [RECOMMEND], onHostToolCall, timeoutMs,
})

test('首轮终态 → completed；recommend 同步交回（盖序号、不盖 executionId）；不建 dsh 会话、不登记所有权；临时 cwd 用后删除', async () => {
  const calls: HostToolCall[] = []
  const { adapter, session, inputs } = sealedAdapter((s, input) => {
    void input.onHostToolCall({ toolName: 'recommend', args: { action: 'done', reason: 'r' }, via: 'callback' })
      .then(() => { s.emit({ kind: 'turn_completed', ...at } as never) })
  })
  const { registry, created, registered, store } = makeRegistry(adapter)
  const outcome = await registry.runSealed(request(async call => { calls.push(call); return { ok: true, text: '已收到' } }))
  assert.equal(outcome.ended, 'completed')
  assert.equal(outcome.cliSessionRef, 'thread-1')
  assert.deepEqual(calls.map(c => [c.toolName, c.callSeq, c.executionId]), [['recommend', 1, undefined]])
  assert.deepEqual(inputs[0]?.hostTools, [RECOMMEND])
  assert.equal(inputs[0]?.prompt, '给出下一步推荐')
  assert.equal(created.length, 0, '不建 dsh 会话')
  assert.equal(registered.length, 0, '不注册 agent')
  assert.equal(store.records.size, 0, '不登记所有权')
  assert.equal(session.disposed, true, '首轮终态即释放进程')
  assert.equal(existsSync(inputs[0]?.workspace ?? ''), false, '进程释放之后删除临时 cwd')
})

test('每次新建一个不同的临时 cwd', async () => {
  const cwds: string[] = []
  for (let i = 0; i < 2; i += 1) {
    const { adapter, inputs } = sealedAdapter(s => { s.emit({ kind: 'turn_completed', ...at } as never) })
    const { registry } = makeRegistry(adapter)
    await registry.runSealed(request(async () => ({ ok: true, text: '' })))
    cwds.push(inputs[0]?.workspace ?? '')
  }
  assert.notEqual(cwds[0], cwds[1])
})

test('封闭建立 / 核验失败（openSealed 抛错）→ sealed_failed，不降级为 start', async () => {
  const { adapter, inputs } = sealedAdapter(() => undefined, {
    openThrows: new ExecutorServiceError({ code: 'protocol', message: 'mcpServerStatus 仍有工具' }),
  })
  const { registry } = makeRegistry(adapter)
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '' })))
  assert.equal(outcome.ended, 'sealed_failed')
  assert.match(outcome.reason ?? '', /mcpServerStatus/u)
  assert.equal(adapter.opened.length, 0, '不得退回普通 open')
  assert.equal(existsSync(inputs[0]?.workspace ?? ''), false)
})

test('运行期越界（适配器报 sealed violation 错误事件）→ sealed_failed 并释放', async () => {
  const { adapter, session } = sealedAdapter(s => {
    s.emit({ kind: 'error', code: SEALED_VIOLATION_CODE, message: '白名单外 item：commandExecution', ...at } as never)
  })
  const { registry } = makeRegistry(adapter)
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '' })))
  assert.equal(outcome.ended, 'sealed_failed')
  assert.match(outcome.reason ?? '', /commandExecution/u)
  assert.equal(session.disposed, true)
})

test('超时 → timeout 并释放进程', async () => {
  const { adapter, session } = sealedAdapter(() => undefined)
  const { registry } = makeRegistry(adapter)
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '' }), 20))
  assert.equal(outcome.ended, 'timeout')
  assert.equal(session.disposed, true)
})

test('进程先退出（事件流结束、没有轮次终态）→ interrupted', async () => {
  const { adapter } = sealedAdapter(s => { void s.dispose() })
  const { registry } = makeRegistry(adapter)
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '' })))
  assert.equal(outcome.ended, 'interrupted')
})

test('适配器不支持封闭形态 → sealed_failed（不降级执行）', async () => {
  const { registry, adapter } = makeRegistry()
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '' })))
  assert.equal(outcome.ended, 'sealed_failed')
  assert.equal(adapter.opened.length, 0)
})

test('F005-CODE-010：超时覆盖 openSealed 的建立阶段（同一截止时刻）→ 建立卡住也按时 timeout；迟到返回的会话随后被释放、临时 cwd 被删', async () => {
  const session = fakeSession('codex')
  let release!: () => void
  const late = new Promise<void>(resolve => { release = resolve })
  let workspace = ''
  const adapter = Object.assign(fakeAdapter({ session }), {
    async openSealed(input: AdapterSealedOpenInput) { workspace = input.workspace; await late; return session },
  })
  const { registry } = makeRegistry(adapter)
  const started = Date.now()
  const outcome = await registry.runSealed(request(async () => ({ ok: true, text: '已收到' }), 60))
  assert.equal(outcome.ended, 'timeout')
  assert.ok(Date.now() - started < 1_000, '建立阶段不另算超时')
  release()
  await new Promise(resolve => { setTimeout(resolve, 20) })
  assert.equal(session.disposed, true, '迟到返回的会话被释放，不留孤儿进程')
  assert.equal(existsSync(workspace), false)
})
