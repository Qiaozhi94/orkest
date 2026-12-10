/**
 * F007 T017 / NFR-001 / TR-002 / AC-010 —— 失败映射与进程回收（假 CLI）：未安装 / 版本过低 / 未登录在拉起前以稳定分类拒绝；
 * 握手超时 / 首轮无响应 → protocol 并回收进程；进程退出或被外部杀死 → process_exit；卸载时回收全部在世进程，无孤儿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { HANG, drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../src/index.ts'
import { AUTH_SIGNED_OUT, FakeRunner, fixture } from './support/fake-runner.ts'

const OPEN = { executionId: 'e1', workspace: '/w', prompt: 'hi' }
const FAST = { handshakeMs: 60, sessionMs: 60, turnIdleMs: 60, cancelMs: 60 }

async function rejectsWith(runner: FakeRunner, code: string, message: RegExp): Promise<void> {
  const { adapter } = createOpencodeAdapter({ runner, timeouts: FAST })
  await assert.rejects(adapter.open(OPEN), (error: { code?: string; message?: string }) => error.code === code && message.test(error.message ?? ''))
  assert.equal(runner.spawns.length, 0, '拉起之前就拒绝：没有进程')
}

test('未安装 → missing_binary', async () => {
  const runner = new FakeRunner()
  runner.detection = { executorId: 'opencode', state: 'offline', reason: 'missing_binary：opencode 的 CLI 不可用（候选："opencode"）', observedAt: 1 }
  await rejectsWith(runner, 'missing_binary', /opencode/u)
})

test('版本低于已验证下限 → incompatible_version；只是高于范围 → 只告警、照常拉起', async () => {
  const low = new FakeRunner()
  low.detection = { ...low.detection, version: '1.17.9', versionWarning: 'incompatible_version：…' }
  await rejectsWith(low, 'incompatible_version', /1\.17\.9/u)
  const high = new FakeRunner()
  high.detection = { ...high.detection, version: '1.19.2', versionWarning: 'incompatible_version：opencode 版本 1.19.2 不在已验证范围内' }
  const { adapter } = createOpencodeAdapter({ runner: high, timeouts: FAST })
  const session = await adapter.open(OPEN)
  assert.equal(high.spawns.length, 1)
  await session.dispose()
})

test('未登录（auth list 0 credentials）→ not_signed_in', async () => {
  const runner = new FakeRunner()
  runner.auth = AUTH_SIGNED_OUT
  await rejectsWith(runner, 'not_signed_in', /auth list/u)
})

test('规则表取不到（agent list 失败）→ protocol，拉起前拒绝（fail closed）', async () => {
  const runner = new FakeRunner()
  runner.agentList = () => ({ code: 1, lines: [], stderr: 'boom', timedOut: false, truncated: false })
  await rejectsWith(runner, 'protocol', /生效权限规则/u)
})

async function openWith(configure: (runner: FakeRunner) => void): Promise<{ runner: FakeRunner; events: ExecutorEvent[] }> {
  const runner = new FakeRunner()
  configure(runner)
  const { adapter } = createOpencodeAdapter({ runner, timeouts: FAST })
  const session = await adapter.open(OPEN)
  return { runner, events: drain(session.events) }
}

test('握手超时 → protocol，回收进程', async () => {
  const { runner, events } = await openWith(r => { r.onSpawn = proc => { proc.handlers.set('initialize', () => HANG) } })
  await waitFor(() => events.some(e => e.kind === 'error'))
  assert.deepEqual(events.filter(e => e.kind === 'error').map(e => (e as { code: string }).code), ['protocol'])
  assert.match((events.find(e => e.kind === 'error') as { message: string }).message, /initialize/u)
  await waitFor(() => runner.spawns[0]!.proc.terminated > 0)
})

test('首轮无响应 → protocol + session/cancel；取消后仍无回执 → 回收进程', async () => {
  const { runner, events } = await openWith(() => undefined)
  await waitFor(() => events.some(e => e.kind === 'error'), 2000)
  const proc = runner.spawns[0]!.proc
  await waitFor(() => proc.requests('session/cancel').length === 1)
  await waitFor(() => proc.terminated > 0, 2000)
  await waitFor(() => events.some(e => e.kind === 'status' && e.state === 'exited'))
})

test('进程在轮次中退出 / 被外部杀死 → process_exit + exited', async () => {
  for (const code of [1, 137]) {
    const { runner, events } = await openWith(() => undefined)
    const proc = runner.spawns[0]!.proc
    await waitFor(() => proc.requests('session/prompt').length === 1)
    proc.die(code)
    await waitFor(() => events.some(e => e.kind === 'status' && e.state === 'exited'))
    assert.ok(events.some(e => e.kind === 'error' && e.code === 'process_exit'))
  }
})

test('无孤儿：卸载时回收本插件拉起、尚未退出的全部进程', async () => {
  const runner = new FakeRunner()
  const handle = createOpencodeAdapter({ runner, timeouts: { ...FAST, turnIdleMs: 60_000 } })
  await handle.adapter.open(OPEN)
  await handle.adapter.open({ ...OPEN, executionId: 'e2' })
  await waitFor(() => runner.spawns.every(s => s.proc.requests('session/prompt').length === 1))
  await handle.disposeProcesses()
  assert.ok(runner.spawns.every(s => s.proc.exited), '全部进程已回收')
})

test('F007-CODE-013：spawn 同步抛错且并行的规则表也失败 → open 以结构化失败拒绝，核验器的 rejection 不成为未处理的 rejection', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const runner = new FakeRunner()
    runner.agentList = call => (call.env?.['OPENCODE_CONFIG_CONTENT'] === undefined
      ? { code: 0, lines: fixture('agent-list-pure-base.txt').split('\n'), stderr: '', timedOut: false, truncated: false }
      : new Promise((_, reject) => { setTimeout(() => { reject(new Error('agent list boom')) }, 5) }))
    runner.spawn = () => { throw new Error('spawn EACCES') }
    const { adapter } = createOpencodeAdapter({ runner, timeouts: FAST })
    await assert.rejects(adapter.open(OPEN), (error: { code?: string; message?: string }) => error.code === 'protocol' && /EACCES/u.test(error.message ?? ''))
    await new Promise(resolve => { setTimeout(resolve, 50) })
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
