/**
 * F033 T032（`FR-010`）— Core Remote 在就绪前统一返回结构化拒绝（`not_ready` / `start_failed` / `instance_locked`）。
 *
 * 浏览器侧门面：签名本就含 `Rejection` 的端点原样交给调用方；签名不含 `Rejection` 的读端点（任务列表、Room、执行器、
 * 组合、建任务…）把拒绝转成 {@link RemoteCallError}（message 带服务端原文），走调用方既有的失败路径——
 * 不让一个拒绝对象冒充数组 / 记录流进界面。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { coordinatorApiOf, coreApiOf, RemoteCallError } from '../src/client/data/api.ts'
import type { RemoteNamespaces } from '../src/client/data/api.ts'

const LOCKED = { ok: false, code: 'instance_locked', message: '另一个 Orkest 实例（pid 7，锁文件 /d/orkest.lock）正在使用这份数据；确认它已退出后可删除该锁文件' }

function remoteReturning(value: unknown): RemoteNamespaces {
  const ns = new Proxy({}, { get: () => async () => ({ ok: true, value }) })
  return { orkestTasks: ns, orkestRooms: ns, orkestDispatch: ns, orkestProjection: ns } as unknown as RemoteNamespaces
}

test('读端点收到门控拒绝 → RemoteCallError，message 带服务端原文（pid 与锁文件路径）', async () => {
  const api = coreApiOf(remoteReturning(LOCKED))
  for (const [name, call] of [
    ['taskList', () => api.taskList()], ['roomView', () => api.roomView('r')], ['executors', () => api.executors()], ['combos', () => api.combos()],
    ['getTask', () => api.getTask('t')], ['createTask', () => api.createTask('g', 'k')], ['executionAnswer', () => api.executionAnswer('e')],
  ] as const) {
    await assert.rejects(call(), (e: unknown) => e instanceof RemoteCallError && e.message.includes('pid 7') && e.message.includes('/d/orkest.lock'), name)
  }
})

test('签名含 Rejection 的端点：拒绝原样返回（调用方按 code 呈现）', async () => {
  const api = coreApiOf(remoteReturning(LOCKED))
  assert.deepEqual(await api.setFlags('t', { pinned: true }), LOCKED)
  assert.deepEqual(await api.send({ roomId: 'r', clientMessageId: 'm', body: 'b', mentions: [] }), LOCKED)
  assert.deepEqual(await api.stop('d'), LOCKED)
  const coordinator = coordinatorApiOf(new Proxy({}, { get: () => async () => ({ ok: true, value: LOCKED }) }) as never)
  assert.deepEqual(await coordinator.reject('d'), LOCKED)
  await assert.rejects(coordinator.carriers(), RemoteCallError, 'carriers 签名不含 Rejection')
})

test('正常值照常通过（数组、null、记录）', async () => {
  assert.deepEqual(await coreApiOf(remoteReturning([])).taskList(), [])
  assert.equal(await coreApiOf(remoteReturning(null)).getTask('t'), null)
})
