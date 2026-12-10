/**
 * F040 T021 / FR-008 —— 所有权记录的 `launch_major`：适配器会话给出拉起主版本才写（首次 open、复活、接管都覆盖写入）；
 * 续接时把记录里的值（缺省 = 旧记录没有）原样交给适配器的 `recordedLaunchMajor`。字段 optional（静默失效 #2）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ownedSessionRecordSchema } from '../src/owned-session.ts'
import { fakeAdapter, fakePersistence, fakeSession, makeRegistry } from './support/registry-harness.ts'

const START = { executorId: 'codex', workspace: '/tmp/ws', prompt: '跑一轮' }
const tick = () => new Promise<void>(resolve => { setTimeout(resolve, 10) })

/** 每次 open 给一个带 `launchMajor` 的假会话，并记下 open 入参。 */
function majorAdapter(majors: readonly (number | undefined)[]) {
  const sessions = majors.map(major => Object.assign(fakeSession(), major === undefined ? {} : { launchMajor: major }))
  const base = fakeAdapter({ session: sessions[0] })
  const opened: { resumeSessionId?: string; recordedLaunchMajor?: number }[] = []
  const adapter = { ...base, async open(input: { resumeSessionId?: string; recordedLaunchMajor?: number }) { opened.push(input); return sessions[opened.length - 1]! } }
  return { adapter: adapter as unknown as typeof base, sessions, opened }
}

async function startedThenExited(majors: readonly (number | undefined)[]) {
  const rec = majorAdapter(majors)
  const h = makeRegistry(rec.adapter, fakePersistence())
  await h.registry.start({ ...START, sessionId: 's1' })
  rec.sessions[0]!.emit({ kind: 'status', state: 'running', sessionId: 'cli-1', at: 1, elapsedMs: 0 } as never)
  rec.sessions[0]!.emit({ kind: 'status', state: 'exited', at: 1, elapsedMs: 0 } as never)
  await tick()
  return { ...h, ...rec }
}

test('F040 T021：schema 里 launch_major 可选——旧记录（没有该字段）照常通过', () => {
  const old = { sessionId: 's', executorId: 'opencode', runtimeId: 'local', state: 'registered', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 }
  assert.equal(ownedSessionRecordSchema.safeParse(old).success, true)
  assert.equal(ownedSessionRecordSchema.safeParse({ ...old, launch_major: 2 }).success, true)
})

test('F040 T021：首次 open 记下适配器给出的拉起主版本；不给就不写', async () => {
  const withMajor = await startedThenExited([1, 2])
  assert.equal(withMajor.store.records.get('s1')?.launch_major, 1)
  const without = await startedThenExited([undefined, undefined])
  assert.equal('launch_major' in (without.store.records.get('s1') ?? {}), false)
})

test('F040 T021：复活把记录里的主版本交给适配器（recordedLaunchMajor），拉起后覆盖写入本次的主版本', async () => {
  const h = await startedThenExited([1, 2])
  await h.registry.takeover('s1')
  assert.deepEqual([h.opened[1]?.resumeSessionId, h.opened[1]?.recordedLaunchMajor], ['cli-1', 1])
  assert.equal(h.store.records.get('s1')?.launch_major, 2)
})

test('F040 T021：旧记录没有 launch_major → 续接时不带 recordedLaunchMajor（由适配器按「F040 之前」解读）', async () => {
  const h = await startedThenExited([1, 2])
  const { launch_major: _dropped, ...old } = h.store.records.get('s1')!
  h.store.records.set('s1', old)
  await h.registry.takeover('s1')
  assert.equal('recordedLaunchMajor' in (h.opened[1] ?? {}), false)
})
