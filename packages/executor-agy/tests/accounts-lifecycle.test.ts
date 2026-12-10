/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. apply 的 accounts / label getter 在 loader/volatile-update 后差量生效；旧句柄不复用。
 * 2. 删除先关闸、注销、结束成员与探测；不调用 ExecutorService.release，不删除目录。
 * 3. 进程退出事件映射 error/process_exit，等待审批随退出失效；OwnedSession 不释放由 Registry 集成验证。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { plugin, registryPair, deferred, settle, ROOT, load, info, temp } from '../../../tests/support/f050-harness.ts'


test('AC-005：双账号删除只注销 work，目录和哨兵保留，同 id 加回为新句柄', async t => {
  const h = await plugin(t); const before = h.registered.get('agy-work'); const a = h.registered.get('agy')
  assert.ok(before); assert.ok(a)
  const dir = join(h.profileDir, 'orkest', 'agy-accounts', 'work', '.gemini')
  writeFileSync(join(dir, '登录态保留哨兵'), '不含凭据')
  await h.update([])
  assert.equal(h.registered.has('agy-work'), false); assert.equal(h.registered.get('agy'), a)
  assert.equal(existsSync(dir), true); assert.equal(readFileSync(join(dir, '登录态保留哨兵'), 'utf8'), '不含凭据')
  assert.equal(h.log.includes('释放写所有权'), false)
  await h.update([{ id: 'work', label: '工作号' }])
  assert.ok(h.registered.has('agy-work')); assert.notEqual(h.registered.get('agy-work'), before)
  const fresh = h.registered.get('agy-work')!; assert.equal((await fresh.probe()).state, 'online')
  assert.equal(fresh.descriptor.id, before.descriptor.id)
})
test('AC-005：改名只更新显示名、默认句柄与 work 句柄均不重建', async t => {
  const h = await plugin(t); const a = h.registered.get('agy'); const b = h.registered.get('agy-work')
  assert.ok(a); assert.ok(b)
  await h.update([{ id: 'work', label: '新工作号' }], '私人')
  assert.equal(h.registered.get('agy'), a); assert.equal(h.registered.get('agy-work'), b)
  assert.equal((b.descriptor as {displayName?: string}).displayName, 'agy（新工作号）')
  assert.equal((a.descriptor as {displayName?: string}).displayName, 'agy（私人）')
})
test('AC-005：账号探测已到 runner.detect 后挂起，删除再放行不 spawn', async t => {
  const h = await plugin(t); const b = h.registered.get('agy-work'); assert.ok(b)
  const entered = deferred(); const release = deferred(); const detect = h.runner.detect.bind(h.runner)
  h.runner.detect = async spec => { entered.resolve(); await release.promise; return detect(spec) }
  const pending = b.probe().catch(e => e as unknown)
  await entered.promise; await h.update([]); const n = h.runner.spawns.length
  release.resolve(); await pending; await settle()
  assert.equal(h.runner.spawns.length, n)
})
test('AC-005：成员 prepareLaunch 的 detect 挂起时删除，放行后拒绝、不起新进程', async t => {
  const h = await plugin(t); const b = h.registered.get('agy-work'); assert.ok(b)
  const entered = deferred(); const release = deferred(); const detect = h.runner.detect.bind(h.runner)
  t.after(() => release.resolve())
  h.runner.detect = async spec => { entered.resolve(); await release.promise; return detect(spec) }
  const pending = b.open({ executionId: 'f050-launch-race', workspace: temp(t), prompt: '' })
  const refused = assert.rejects(pending, (e: {code?: string; message?: string}) => {
    assert.equal(e.code, 'not_ready'); assert.match(e.message ?? '', /agy 账号 work 已移除/u); return true
  })
  await entered.promise; await h.update([]); const n = h.runner.spawns.length
  release.resolve(); await refused
  assert.equal(h.runner.spawns.length, n)
})
test('AC-005：成员已运行，移除后退出结算 error、审批失效、写所有权不释放，另一账号存活', async t => {
  const h = await registryPair()
  const { fakeSession } = await import('../../executor-shared/tests/support/registry-harness.ts')
  const { stampEvent } = await import('@qiaozhi/orkest-contracts')
  t.after(async () => { await h.a.session.dispose(); await h.b.session.dispose() })
  const a = await h.registry.start({ executorId: 'agy', workspace: '/a', prompt: '运行 A' })
  h.b.open = async () => h.b.session
  const b = await h.registry.start({ executorId: 'agy-work', workspace: '/b', prompt: '运行 B' })
  const unregisters = h.unregisters(); const records = [...h.store.records.keys()]
  const closes = h.persistence.closes
  assert.ok(records.length > 0)
  h.registry.handleEvent(b.sessionId, stampEvent({ kind: 'status', state: 'running', sessionId: 'cli-work' }, 1, 1))
  h.registry.handleEvent(b.sessionId, stampEvent({ kind: 'approval_request', requestId: 'p', approvalKind: 'command_execution', detail: null }, 1, 1))
  h.off()
  h.b.session.emit(stampEvent({ kind: 'error', code: 'process_exit', message: '账号移除进程退出' }, 2, 2))
  h.b.session.emit(stampEvent({ kind: 'status', state: 'exited' }, 3, 3))
  await settle()
  assert.equal(h.unregisters(), unregisters)
  assert.equal(h.persistence.closes, closes, '进程退出不放写句柄')
  assert.deepEqual([...h.store.records.keys()], records)
  await assert.rejects(() => h.registry.approve({ sessionId: b.sessionId, requestId: 'p', decision: 'allow' }), /没有|退出|失效|不可/u)
  assert.equal(await h.registry.sessionAlive(a.sessionId), true)
  const fresh = h.make('agy-work'); fresh.session = fakeSession('agy-work')
  const opens: unknown[] = []
  fresh.open = async input => { opens.push(input); return fresh.session }
  h.registry.register(fresh)
  t.after(() => fresh.session.dispose())
  await h.registry.takeover(b.sessionId)
  await h.registry.continue({ sessionId: b.sessionId, prompt: '恢复续派' })
  assert.deepEqual(fresh.session.prompts, ['恢复续派'])
  assert.equal((opens[0] as { resumeSessionId?: string }).resumeSessionId, 'cli-work')
  assert.equal(h.unregisters(), unregisters)
})
test('AC-005：删除实现显式先 close 再注销再 dispose，不调用 release', () => {
  const code = readFileSync(new URL('packages/executor-agy/src/index.ts', ROOT), 'utf8')
  assert.match(code, /\.close\(\)[\s\S]*?(?:unregister|disposeRegistration|unregisterExecutor)[\s\S]*?disposeProcesses/u)
  assert.doesNotMatch(code, /\.release\(/u)
})
test('AC-005：双账号在飞，work 进程退出结算 failed/process_exit，审批失效、缺省仍 submitted', async t => {
  const { coreFixture } = await import('../../core-service/tests/support/core.ts')
  const { FakeExecutors } = await import('../../core-service/tests/support/fake-executors.ts')
  const { fakeScratch } = await import('../../core-service/tests/support/fake-scratch.ts')
  const { waitFor } = await import('./support/fake-agy.ts')
  const { createCoreFacade } = await load<typeof import('../../core-service/src/wiring.ts')>('packages/core-service/src/wiring.ts', ['createCoreFacade'])
  const f = await coreFixture(); const executors = new FakeExecutors()
  executors.register('agy'); executors.register('agy-work')
  executors.local = async () => ({ runtimeId: 'local', hostname: '验收机', kind: 'local', state: 'online', observedAt: 10, adapters: [info('agy'), info('agy-work')] })
  const core = await createCoreFacade({ store: f.store, operations: f.operations, executors, runtimes: executors, readSessionEvents: executors.readSessionEvents,
    subscribeChanges: () => () => undefined, fallbackWorkspace: '/repo', scratch: fakeScratch(), now: f.now, startWindowMs: 0 })
  t.after(async () => { core.close(); await f.close() })
  core.dispatch.markReady()
  const combos = (await core.combos()).filter(c => c.executorId === 'agy' || c.executorId === 'agy-work')
  assert.equal(combos.length, 2)
  const { room } = await core.tasks.createTask({ goal: '并发退出验收', idempotencyKey: 'f050-exit-task' })
  const sent = await core.dispatch.send({ roomId: room.room_id, clientMessageId: 'f050-exit', body: '并发运行', mode: 'implement', mentions: combos.map(c => ({ comboRef: c.comboRef })) })
  assert.ok(sent.ok)
  await waitFor(() => executors.calls.start.length === 2 && f.store.list('executions').length === 2)
  const executions = f.store.list('executions'); assert.equal(executions.length, 2)
  const work = executions.find(e => e.executor_id === 'agy-work'); assert.ok(work)
  const normal = executions.find(e => e.executor_id === 'agy'); assert.ok(normal)
  executors.emit(work.executor_session_id, { kind: 'approval_request', requestId: 'remove-pending', approvalKind: 'command_execution', detail: null, at: 1, elapsedMs: 0 })
  await waitFor(() => core.dispatch.pending.approvals().length === 1)
  executors.unregister('agy-work')
  executors.emit(work.executor_session_id, { kind: 'error', code: 'process_exit', message: '账号删除结束进程', at: 2, elapsedMs: 0 })
  executors.emit(work.executor_session_id, { kind: 'status', state: 'exited', at: 3, elapsedMs: 0 })
  await waitFor(() => f.store.get('dispatches', work.dispatch_id)?.state === 'failed')
  const failed = f.store.get('dispatches', work.dispatch_id)
  assert.equal(failed?.failure_code, 'process_exit')
  assert.equal(core.dispatch.pending.approvals().length, 0)
  assert.equal(f.store.get('dispatches', normal.dispatch_id)?.state, 'submitted')
})
