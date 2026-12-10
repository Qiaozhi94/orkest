/**
 * F011（IR-001～IR-005）——浏览器侧门面把会话面与任务生命周期的调用打到正确的 Remote 命名空间与方法、入参形状与服务端一致；
 * 业务拒绝原样交给调用方（这些端点签名都含 Rejection）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { coreApiOf } from '../src/client/data/api.ts'
import type { RemoteNamespaces } from '../src/client/data/api.ts'

function recording() {
  const calls: { ns: string; name: string; input: unknown }[] = []
  const nsOf = (ns: string) => new Proxy({}, { get: (_t, name) => async (input: unknown) => { calls.push({ ns, name: String(name), input }); return { ok: true, value: { ok: false, code: 'scope_closing', message: 'x' } } } })
  const remote = { orkestTasks: nsOf('orkestTasks'), orkestRooms: nsOf('orkestRooms'), orkestDispatch: nsOf('orkestDispatch'), orkestProjection: nsOf('orkestProjection') } as unknown as RemoteNamespaces
  return { api: coreApiOf(remote), calls }
}

test('任务生命周期与会话动作打到正确的命名空间，入参形状与服务端 Remote 一致；拒绝原样返回', async () => {
  const { api, calls } = recording()
  const out = await api.closeTask({ taskId: 't', fingerprint: 'f', idempotencyKey: 'k' })
  assert.deepEqual(out, { ok: false, code: 'scope_closing', message: 'x' })
  await api.setGoal('t', '新目标', 2)
  await api.reopenTask('t', 'k2')
  await api.restoreTask('t', 'k3')
  await api.archiveTask({ taskId: 't', fingerprint: 'f', idempotencyKey: 'k4' })
  await api.startRoom({ body: 'hi', mentions: [], clientMessageId: 'm', idempotencyKey: 'k5' } as never)
  await api.renameRoom('r', '名')
  await api.previewWindDown({ taskId: 't' } as never, 'close' as never)
  await api.endRoom({ roomId: 'r', fingerprint: 'f', idempotencyKey: 'k6' })
  await api.linkToNewTask({ roomId: 'r', goal: 'g', idempotencyKey: 'k7' })
  await api.goalText('t', 1)
  await api.archiveRoom('r')
  await api.restoreRoom('r')
  assert.deepEqual(calls.map(c => `${c.ns}.${c.name}`), [
    'orkestTasks.closeTask', 'orkestTasks.setGoal', 'orkestTasks.reopenTask', 'orkestTasks.restoreTask', 'orkestTasks.archiveTask',
    'orkestRooms.startRoom', 'orkestRooms.renameRoom', 'orkestRooms.previewWindDown', 'orkestRooms.endRoom', 'orkestRooms.linkToNewTask',
    'orkestProjection.goalText', 'orkestRooms.archiveRoom', 'orkestRooms.restoreRoom',
  ])
  assert.deepEqual(calls[1]?.input, { taskId: 't', goal: '新目标', expectedRevision: 2 })
  assert.deepEqual(calls[2]?.input, { taskId: 't', idempotencyKey: 'k2' })
  assert.deepEqual(calls[7]?.input, { scope: { taskId: 't' }, action: 'close' })
  assert.deepEqual(calls[10]?.input, { taskId: 't', revision: 1 })
  // BUG-20261012008：归档 / 恢复与服务端 Remote 入参一致
  assert.deepEqual([calls[11]?.input, calls[12]?.input], [{ roomId: 'r' }, { roomId: 'r' }])
})
