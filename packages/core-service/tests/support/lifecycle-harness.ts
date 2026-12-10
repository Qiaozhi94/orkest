/**
 * F011 生命周期动作的测试台：dispatchHarness（真实存储 + 假执行器）+ 协调服务 + LifecycleService（与 wiring 同一组装）。
 */
import assert from 'node:assert/strict'

import { userParticipantIdOf } from '@qiaozhi/orkest-core-domain'
import { createOperationLog } from '@qiaozhi/orkest-core-storage'
import type { ApprovalTier, Dispatch, Room } from '@qiaozhi/orkest-core-domain'

import { LifecycleService } from '../../src/lifecycle-service.ts'
import { CoordinatorService } from '../../src/logic.ts'
import type { Rejection } from '../../src/logic.ts'
import { ensureUserParticipant } from '../../src/room-writer.ts'
import { CLAUDE, DEFAULT_FACTS, at, dispatchHarness } from './dispatch-harness.ts'
import type { CoreFixture } from './core.ts'

export type LifecycleHarness = Awaited<ReturnType<typeof lifecycleHarness>>

export async function lifecycleHarness(opts: { timeoutMs?: number; wrapStore?: (store: CoreFixture['store']) => CoreFixture['store']; keyPrefix?: () => string; defaultTier?: () => ApprovalTier } = {}) {
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS }, ...(opts.wrapStore === undefined ? {} : { wrapStore: opts.wrapStore }) })
  const store = opts.wrapStore === undefined ? h.f.store : opts.wrapStore(h.f.store)
  const coordinator = new CoordinatorService({ ...h.f, store, comboFacts: async () => DEFAULT_FACTS }, h.dispatch)
  coordinator.attach()
  h.executors.setCapabilities('codex', { stop: true })
  h.executors.setCapabilities('claude-code', { stop: true })
  // 操作记录也经（可能被包装的）存储写：崩溃矩阵把操作的逐阶段推进也算进「每一次写」。
  const operations = opts.wrapStore === undefined ? h.f.operations : createOperationLog(store)
  const lifecycle = new LifecycleService({
    store, operations, now: h.f.now, dispatch: h.dispatch, coordinator, executors: h.executors,
    timeoutMs: opts.timeoutMs ?? 2_000, pollMs: 5, log: () => undefined, ...(opts.keyPrefix === undefined ? {} : { keyPrefix: opts.keyPrefix }), ...(opts.defaultTier === undefined ? {} : { defaultTier: opts.defaultTier }),
  })
  /** 停止请求到达后执行器随即报 stopped。 */
  const stopsPromptly = (): void => {
    const real = h.executors.stop.bind(h.executors)
    h.executors.stop = async req => {
      await real(req)
      setTimeout(() => { void h.emit(req.sessionId, { kind: 'status', state: 'stopped', ...at(9) }) }, 5)
    }
  }
  /** 直接加一个 Room（缺省属于测试台的任务；`independent` 为独立 Room）。 */
  const addRoom = async (roomId: string, over: Partial<Room> = {}, independent = false): Promise<Room> => {
    const room: Room = { room_id: roomId, title: roomId, state: 'active', created_at: h.f.now(), ...(independent ? {} : { task_id: h.task.task_id }), ...over }
    await h.f.store.put('rooms', room)
    await ensureUserParticipant(h.f, roomId)
    return room
  }
  let n = 0
  const propose = async (roomId = h.room.room_id, notBefore?: number): Promise<Dispatch> => {
    const id = `hs-${++n}`
    const r = await h.dispatch.propose({
      roomId, origin: 'member_recommended', sourceId: id, comboRef: CLAUDE.comboRef, mode: 'implement', instruction: '接着做',
      recommendation: { source: 'member', suggestion_id: id, action: notBefore === undefined ? 'next_member' : 'pause_until_quota', rule: 'member_handoff', reason: 'r' },
      ...(notBefore === undefined ? {} : { notBefore }),
    })
    assert.ok(!('ok' in r), JSON.stringify(r))
    return r
  }
  return { h, coordinator, lifecycle, stopsPromptly, addRoom, propose, userOf: userParticipantIdOf }
}

export const ok = <T>(r: T | Rejection): T => { assert.ok(!(typeof r === 'object' && r !== null && 'ok' in r && (r as Rejection).ok === false), JSON.stringify(r)); return r as T }
export const refused = (r: unknown): Rejection => { assert.ok(typeof r === 'object' && r !== null && 'ok' in r && (r as Rejection).ok === false, `预期拒绝，实际 ${JSON.stringify(r)}`); return r as Rejection }
