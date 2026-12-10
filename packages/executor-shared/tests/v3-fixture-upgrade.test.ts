/**
 * F035 T011（AC-003）：升级前的 V3 成员会话（T001 夹具，经 F035 一次性修复工具（已退役）修复后入库的
 * `v3-member-session-repaired/`）在 dsh 0.2.1 下经真实 JSONL 后端读回、接管（写方式打开即发布 V4 后继）、续派，不报会话损坏；
 * 续派后再次重开读回仍满足 V4 生命周期关系。对照：未修复的原夹具 0.2.1 读不回（升级前必须修复的理由）。
 *
 * none / zstd 两种压缩各一遍（日用会话是 zstd）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { SessionStore } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SessionEventMapper, type MappedEvent } from '../src/mapping.ts'
import { restoredSessionOptions, turnClosers } from '../src/restore.ts'
import { assertV4Lifecycle } from './support/v4-lifecycle.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const SESSIONS = ['ses_f035_fixture_a', 'ses_f035_fixture_b', 'ses_f035_fixture_c'] as const
type Compression = 'none' | 'zstd'
type Obj = Record<string, unknown>

interface Handle {
  readonly header: unknown
  readonly inheritedEventCount: number
  read(offset?: number): Promise<{ readonly events: readonly unknown[]; readonly eventState: string }>
  append(events: readonly unknown[]): Promise<void>
  close(): Promise<void>
}
interface LiveSession { snapshotEvents(offset: number): readonly unknown[]; append(type: string, data: unknown, opts?: { surfaceOp: 'append' }): unknown }
interface Host {
  persistence: { open(id: string, access: 'read' | 'write'): Promise<Handle>; flush(): Promise<void> }
  sessions: { prepare(id: string, o: unknown): LiveSession; enter(s: LiveSession): () => void; announce(s: LiveSession): void }
}

async function phase<T>(root: string, compression: Compression, run: (h: Host) => Promise<T>): Promise<T> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(JsonlPersistence, { root, compression })
    return await run({ persistence: ctx.get('sessionPersistence') as Host['persistence'], sessions: ctx.get('sessions') as unknown as Host['sessions'] })
  } finally {
    await ctx.fiber.dispose()
  }
}

async function readAll(root: string, compression: Compression, id: string): Promise<readonly unknown[]> {
  return phase(root, compression, async h => {
    const handle = await h.persistence.open(id, 'read')
    try { return (await handle.read(0)).events } finally { await handle.close() }
  })
}

const ev = (draft: Obj): ExecutorEvent => ({ at: 1, elapsedMs: 0, ...draft }) as unknown as ExecutorEvent

for (const compression of ['none', 'zstd'] as const) {
  test(`${compression}：未修复的 V3 夹具在 0.2.1 下读不回（对照）`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'orkest-f035-v3-raw-'))
    try {
      cpSync(join(FIXTURES, 'v3-member-session', compression), root, { recursive: true })
      for (const id of SESSIONS) await assert.rejects(readAll(root, compression, id), /v3 to v4/i, `${id} 修复前不应读得回（被 V3 → V4 迁移拒绝，而不是别的原因）`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test(`${compression}：修复后的 V3 会话在 0.2.1 下读回、接管、续派、再读回，不报损坏`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'orkest-f035-v3-up-'))
    try {
      cpSync(join(FIXTURES, 'v3-member-session-repaired', compression), root, { recursive: true })
      for (const id of SESSIONS) {
        const before = await readAll(root, compression, id)
        assertV4Lifecycle(before as never)
        const turnsBefore = before.filter(e => (e as { type: string }).type === 'turn/start').length

        await phase(root, compression, async h => {
          const handle = await h.persistence.open(id, 'write')
          const cold = await handle.read(0)
          const closers = turnClosers(cold.events)
          if (closers.length > 0) await handle.append(closers)
          const session = h.sessions.prepare(id, restoredSessionOptions(handle, cold, closers))
          const suffix = session.snapshotEvents(cold.events.length + closers.length)
          if (suffix.length > 0) await handle.append(suffix)
          h.sessions.enter(session)
          h.sessions.announce(session)
          const mapper = SessionEventMapper.resuming({ sessionId: id, executorId: 'claude-code', model: 'claude-opus-fixture' }, session.snapshotEvents(0))
          const write = (mapped: readonly MappedEvent[]): void => {
            for (const e of mapped) {
              if (e.surfaceOp === undefined) session.append(e.type, e.data)
              else session.append(e.type, e.data, { surfaceOp: e.surfaceOp })
            }
          }
          write(mapper.beginTurn('升级后续派', { rpcId: `exec-after-${id}` }))
          write(mapper.push(ev({ kind: 'tool_use', callId: `${id}-after`, name: 'Bash', input: { command: 'git status' } })))
          write(mapper.push(ev({ kind: 'tool_result', callId: `${id}-after`, output: 'clean', status: 'completed' })))
          write(mapper.push(ev({ kind: 'text', delta: '升级后正常。' })))
          write(mapper.push(ev({ kind: 'turn_completed' })))
          await h.persistence.flush()
          await handle.close()
        })

        const after = await readAll(root, compression, id)
        assertV4Lifecycle(after as never)
        const turns = after.filter(e => (e as { type: string }).type === 'turn/start')
        assert.equal(turns.length, turnsBefore + 1, `${id} 续派多一轮`)
        const anchor = after.findIndex(e => ((e as { data?: { source?: { rpcId?: string } } }).data?.source?.rpcId) === `exec-after-${id}`)
        assert.ok(anchor >= 0, `${id} 续派的轮按 rpcId 可定位（静默失效 #10）`)
        const result = after.find(e => (e as { type: string; data: { message?: { toolCallId?: string } } }).type === 'tool/result'
          && (e as { data: { message?: { toolCallId?: string } } }).data.message?.toolCallId === `${id}-after`) as { data: { message: { role: string } } } | undefined
        assert.equal(result?.data.message.role, 'tool', '升级后写入的结果是 V4 形状')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
