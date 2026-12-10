/**
 * F035 T004 / T009 / T010（AC-002）：成员会话经映射层**真实持久化**（dsh JSONL 后端）写入 → 关闭 → 重开 →
 * 接管读回 → 续派 → 再关闭重开读回。覆盖两轮（第二轮无工具）、一轮多工具、失败结果、晚到入参、停止时未返回的工具。
 *
 * 0.1.6 下作为基线通过；升级到 0.2.1 后、映射仍写 V3 形状时必须变红（T009，不锁定红在编码还是读盘阶段）；
 * T010 改为 V4 形状后转绿。断言对结果消息的 V3 / V4 形状中立，同一份测试跨越升级。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { SessionStore } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { TOOL_INPUT_META_KEY, UNRETURNED_TOOL_RESULT_TEXT, type ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper, type MappedEvent } from '../src/mapping.ts'
import { restoredSessionOptions, turnClosers } from '../src/restore.ts'
import { assertV4Lifecycle } from './support/v4-lifecycle.ts'

type Obj = Record<string, unknown>
const SESSION_ID = 'ses_f035_v4_persistence'
const OPTIONS = { sessionId: SESSION_ID, executorId: 'claude-code', model: 'm' }
const ev = (draft: Obj): ExecutorEvent => ({ at: 1, elapsedMs: 0, ...draft }) as unknown as ExecutorEvent

interface Handle {
  readonly header: unknown
  readonly inheritedEventCount: number
  read(offset?: number): Promise<{ readonly events: readonly unknown[]; readonly eventState: string }>
  append(events: readonly unknown[]): Promise<void>
  close(): Promise<void>
}
interface LiveSession { snapshotEvents(offset: number): readonly unknown[]; append(type: string, data: unknown, opts?: { surfaceOp: 'append' }): unknown; readonly header: unknown }
interface Host {
  persistence: { create(header: unknown): Promise<Handle>; open(id: string, access: 'read' | 'write'): Promise<Handle>; flush(): Promise<void> }
  sessions: { create(id: string, o: unknown): LiveSession; prepare(id: string, o: unknown): LiveSession; enter(s: LiveSession): () => void; announce(s: LiveSession): void }
}

/** 一个阶段 = 一个宿主进程（生产里接管发生在重启后的新进程）。 */
async function phase<T>(root: string, run: (h: Host) => Promise<T>): Promise<T> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(JsonlPersistence, { root, compression: 'zstd' })
    return await run({ persistence: ctx.get('sessionPersistence') as Host['persistence'], sessions: ctx.get('sessions') as unknown as Host['sessions'] })
  } finally {
    await ctx.fiber.dispose()
  }
}

function writer(session: LiveSession): (mapped: readonly MappedEvent[]) => void {
  return mapped => {
    for (const e of mapped) {
      if (e.surfaceOp === undefined) session.append(e.type, e.data)
      else session.append(e.type, e.data, { surfaceOp: e.surfaceOp })
    }
  }
}

/** 结果消息（V3：`role:'user'` + `tool-result` 块；V4：`role:'tool'`，正文与错误标志在消息上）。 */
function resultOf(events: readonly unknown[], callId: string): { isError: boolean; text: string; meta: unknown } {
  const hits = events.filter(e => (e as { type: string }).type === 'tool/result'
    && ((e as { data: { message: { source: { callId: string } } } }).data.message.source.callId === callId))
  assert.equal(hits.length, 1, `${callId} 应恰有一条结果`)
  const data = (hits[0] as { data: { message: Obj; meta?: unknown } }).data
  const block = (data.message['content'] as Obj[])[0]!
  if (block['type'] === 'tool-result') {
    return { isError: block['isError'] === true, text: ((block['content'] as Obj[])[0]!)['text'] as string, meta: data.meta }
  }
  return { isError: data.message['isError'] === true, text: block['text'] as string, meta: data.meta }
}

test('AC-002：真实持久化写入 → 重开 → 接管读回 → 续派 → 重开读回，生命周期关系与结果保真都成立', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orkest-f035-v4-'))
  try {
    await phase(root, async h => {
      const session = h.sessions.create(SESSION_ID, { meta: { cwd: '/workspace' } })
      const handle = await h.persistence.create(session.header)
      const seed = session.snapshotEvents(0)
      if (seed.length > 0) await handle.append(seed)
      const write = writer(session)
      const mapper = new SessionEventMapper(OPTIONS)
      const push = (draft: Obj): void => write(mapper.push(ev(draft)))
      write(mapper.beginTurn('第一轮', { rpcId: 'exec-1' }))
      push({ kind: 'text', delta: '先看看。' })
      push({ kind: 'tool_use', callId: 't1', name: 'Bash', input: { command: 'ls' } })
      push({ kind: 'tool_result', callId: 't1', output: 'a b', status: 'completed' })
      push({ kind: 'tool_use', callId: 't2', name: 'Bash', input: {} })
      push({ kind: 'tool_input', callId: 't2', input: { command: 'make' } })
      push({ kind: 'tool_result', callId: 't2', output: 'error', status: 'failed' })
      push({ kind: 'text', delta: '构建失败。' })
      push({ kind: 'turn_completed' })
      write(mapper.beginTurn('第二轮', { rpcId: 'exec-2' }))
      push({ kind: 'text', delta: '只回答，不用工具。' })
      push({ kind: 'turn_completed' })
      write(mapper.beginTurn('第三轮', { rpcId: 'exec-3' }))
      push({ kind: 'tool_use', callId: 't3', name: 'Read', input: { file_path: 'a' } })
      push({ kind: 'tool_result', callId: 't3', output: 'x', status: 'completed' })
      push({ kind: 'tool_use', callId: 't4', name: 'Bash', input: { command: 'sleep 100' } })
      push({ kind: 'status', state: 'stopped' })
      await h.persistence.flush()
      await handle.close()
    })

    // 重启后接管（takeover.ts 的恢复事务）并续派一轮。
    await phase(root, async h => {
      const handle = await h.persistence.open(SESSION_ID, 'write')
      const cold = await handle.read(0)
      const closers = turnClosers(cold.events)
      if (closers.length > 0) await handle.append(closers)
      const session = h.sessions.prepare(SESSION_ID, restoredSessionOptions(handle, cold, closers))
      const suffix = session.snapshotEvents(cold.events.length + closers.length)
      if (suffix.length > 0) await handle.append(suffix)
      h.sessions.enter(session)
      h.sessions.announce(session)
      const write = writer(session)
      const mapper = SessionEventMapper.resuming(OPTIONS, session.snapshotEvents(0))
      write(mapper.beginTurn('第四轮（续派）', { rpcId: 'exec-4' }))
      write(mapper.push(ev({ kind: 'tool_use', callId: 't5', name: 'Bash', input: { command: 'make' } })))
      write(mapper.push(ev({ kind: 'tool_result', callId: 't5', output: 'ok', status: 'completed' })))
      write(mapper.push(ev({ kind: 'text', delta: '好了。' })))
      write(mapper.push(ev({ kind: 'turn_completed' })))
      await h.persistence.flush()
      await handle.close()
    })

    const events = await phase(root, async h => {
      const handle = await h.persistence.open(SESSION_ID, 'read')
      try {
        return (await handle.read(0)).events
      } finally {
        await handle.close()
      }
    })
    assertV4Lifecycle(events as never)
    const turns = events.filter(e => (e as { type: string }).type === 'turn/start').map(e => (e as { data: { turn: number } }).data.turn)
    assert.deepEqual(turns, [1, 2, 3, 4])
    const anchors = events.filter(e => (e as { type: string }).type === 'user/message').map(e => ((e as { data: { source: { rpcId?: string } } }).data.source.rpcId))
    assert.deepEqual(anchors, ['exec-1', 'exec-2', 'exec-3', 'exec-4'], '续派的轮次按 rpcId 定位（静默失效 #10）')
    assert.deepEqual(['t1', 't2', 't3', 't4', 't5'].map(id => resultOf(events, id).isError), [false, true, false, true, false])
    assert.equal(resultOf(events, 't4').text, UNRETURNED_TOOL_RESULT_TEXT)
    assert.deepEqual(resultOf(events, 't2').meta, { [TOOL_INPUT_META_KEY]: { command: 'make' } })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
