/**
 * F043 T906 [TEST] · 旅程 J5 崩溃窗口与并发（`AC-005`；`NFR-001`、design §5「并发」「崩溃窗口」）。
 *
 * - 写作用域记录之后、写 `workspace_path` 之前崩溃 → 重启续做：仍是同一路径、目录只建一次、记录不丢；
 * - 建目录之后、写记录之前崩溃 → 重启续做：派生同一路径、不产生第二个目录；
 * - 同一条消息 @ 两位成员的并行首次派工：同一路径、目录只建一次、记录一份；
 * - 与 `setTaskRedLines`（另一写任务入口）并发，两种先后：`scratch_path` 与红线都在（串行写链，无丢失更新）。
 *
 * 「目录只建一次」以草稿端口回报 `created: true` 的次数计（内存假端口跨「重启」共用，代表文件系统）。
 *
 * 执行：`node --test tests/journeys/f043/j5-concurrency.test.ts`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApprovalPolicyService } from '@qiaozhi/orkest-core-service/logic'

import type { CoreFixture } from '../../../packages/core-service/tests/support/core.ts'
import { CLAUDE, CODEX, dispatchHarness } from '../../../packages/core-service/tests/support/dispatch-harness.ts'
import { countingScratch, f043Journey, ok, roomScratch, taskScratch } from './harness.ts'

type Store = CoreFixture['store']
type Rec = Record<string, unknown>

/** 可控的存储包装（同一底层存储只包一次：串行写链按存储对象登记）。`onPut` 返回 Promise 时先等它再落盘；返回 'hang' 则永不落盘（进程死了）。 */
function controllable(onPut: (table: string, record: Rec) => Promise<void> | 'hang' | undefined, after?: (table: string, record: Rec) => void) {
  const cache = new WeakMap<object, Store>()
  const hang = new Promise<never>(() => undefined)
  const wrap = (store: Store): Store => {
    const hit = cache.get(store)
    if (hit !== undefined) return hit
    const proxy = new Proxy(store, {
      get(target, prop) {
        if (prop === 'put') {
          return async (table: string, record: Rec) => {
            const gate = onPut(table, record)
            if (gate === 'hang') return hang
            if (gate !== undefined) await gate
            await (target.put as (t: string, r: unknown) => Promise<void>).call(target, table, record)
            after?.(table, record)
          }
        }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    cache.set(store, proxy)
    return proxy
  }
  return wrap
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

for (const window of ['写记录之后、写 workspace_path 之前', '建目录之后、写记录之前'] as const) {
  test(`J5.1 崩溃于${window}：重启续做得到同一路径、目录只建一次、记录不丢`, async () => {
    const scratch = countingScratch()
    let dead = false
    let armed = true
    const wrap = controllable(
      (table, record) => {
        if (dead) return 'hang'
        if (armed && window === '建目录之后、写记录之前' && table === 'tasks' && record.scratch_path !== undefined) { armed = false; dead = true; return 'hang' }
        return undefined
      },
      (table, record) => {
        if (armed && window === '写记录之后、写 workspace_path 之前' && table === 'tasks' && record.scratch_path !== undefined) { armed = false; dead = true }
      },
    )
    const h = await dispatchHarness({ scratch, wrapStore: wrap })
    const expected = taskScratch('/scratch', h.task.task_id)
    const sent = await h.send('m-1', '@codex 干活')
    assert.ok(sent.ok)
    h.timers.fireAll()
    for (let i = 0; i < 100 && !dead; i++) await sleep(2)
    assert.ok(dead, '交付走到了崩溃点')
    assert.equal(h.executors.calls.start.length, 0, '崩溃发生在拉起进程之前')
    assert.deepEqual(scratch.created, [expected], '崩溃前目录已建')

    const r = await h.restart(() => { dead = false })
    try {
      r.timers.fireAll()
      await r.dispatch.idle()
      for (let i = 0; i < 5; i++) { await sleep(2); await r.dispatch.idle() }
      // 重启后再派一次（新成员、新会话）。
      const again = await r.dispatch.send({ roomId: h.room.room_id, clientMessageId: 'm-2', body: '@claude 接着干', mentions: [{ comboRef: CLAUDE.comboRef }], mode: 'implement' })
      assert.ok(again.ok, JSON.stringify(again))
      r.timers.fireAll()
      await r.dispatch.idle()
      for (let i = 0; i < 5; i++) { await sleep(2); await r.dispatch.idle() }
      const d2 = r.f.store.get('dispatches', again.dispatches[0]!.dispatch_id)!
      assert.equal(d2.state, 'submitted', `${d2.state} ${d2.failure_code ?? ''} ${d2.failure_detail ?? ''}`)
      assert.equal(d2.workspace_path, expected, '重试派生同一路径')
      assert.equal(r.f.store.get('tasks', h.task.task_id)?.scratch_path, expected, '记录在（写过的不丢，没写成的补上）')
      for (const d of r.f.store.list('dispatches')) if (d.workspace_path !== undefined) assert.equal(d.workspace_path, expected, `派工 ${d.dispatch_id} 的目录`)
      assert.ok(h.executors.calls.start.every(c => c.workspace === expected), '每次拉起都在同一草稿目录')
      assert.deepEqual(scratch.created, [expected], '目录只建一次（没有第二个目录）')
    } finally { await r.f.close() }
  })
}

test('J5.2 同一条消息 @ 两位成员的并行首次派工：同一路径、目录只建一次、记录一份', async () => {
  const scratch = countingScratch()
  const h = await dispatchHarness({ scratch })
  try {
    const sent = await h.send('m-1', '@两位 各实现一版', [CODEX.comboRef, CLAUDE.comboRef])
    assert.ok(sent.ok)
    assert.equal(sent.dispatches.length, 2)
    await h.elapse()
    for (let i = 0; i < 5; i++) { await sleep(2); await h.dispatch.idle() }
    const expected = taskScratch('/scratch', h.task.task_id)
    const ds = sent.dispatches.map(d => h.f.store.get('dispatches', d.dispatch_id)!)
    assert.deepEqual(ds.map(d => d.state), ['submitted', 'submitted'], JSON.stringify(ds.map(d => [d.failure_code, d.failure_detail])))
    assert.deepEqual(ds.map(d => d.workspace_path), [expected, expected])
    assert.deepEqual(h.executors.calls.start.map(c => c.workspace), [expected, expected])
    assert.equal(h.f.store.get('tasks', h.task.task_id)?.scratch_path, expected)
    assert.deepEqual(scratch.created, [expected], '目录只建一次')
  } finally { await h.f.close() }
})

test('J5.3 独立会话里同一条消息 @ 两位成员：同一 room 草稿目录、只建一次', async () => {
  const scratch = countingScratch()
  const j = await f043Journey({ scratch })
  try {
    const started = ok(await j.lifecycle.startRoom({ body: '@两位 各写一版', mentions: [{ comboRef: CODEX.comboRef }, { comboRef: CLAUDE.comboRef }], mode: 'implement', clientMessageId: 'c-1', idempotencyKey: 'room-1' }))
    assert.ok(started.send.ok)
    await j.elapse()
    const expected = roomScratch('/scratch', started.room.room_id)
    const ds = started.send.dispatches.map(d => j.reload(d.dispatch_id))
    assert.deepEqual(ds.map(d => d.workspace_path), [expected, expected], JSON.stringify(ds.map(d => [d.state, d.failure_code, d.failure_detail])))
    assert.equal(j.room(started.room.room_id).scratch_path, expected)
    assert.deepEqual(scratch.created, [expected])
  } finally { await j.close() }
})

for (const first of ['红线先写、草稿记录后到', '草稿记录先写、红线后到'] as const) {
  test(`J5.4 与 setTaskRedLines 并发（${first}）：scratch_path 与红线都在，不丢失更新`, async () => {
    const scratch = countingScratch()
    let holdRedLines: Promise<void> | undefined
    let holdScratch: Promise<void> | undefined
    let releaseRedLines = (): void => undefined
    let releaseScratch = (): void => undefined
    const held = { redLines: false, scratch: false }
    if (first === '红线先写、草稿记录后到') holdRedLines = new Promise(r => { releaseRedLines = r })
    else holdScratch = new Promise(r => { releaseScratch = r })
    let wrapped: Store | undefined
    const inner = controllable((table, record) => {
      if (table !== 'tasks') return undefined
      if (holdRedLines !== undefined && Array.isArray(record.red_lines) && (record.red_lines as { pattern?: string }[]).some(l => l.pattern === 'terraform destroy*')) { const g = holdRedLines; holdRedLines = undefined; held.redLines = true; return g }
      if (holdScratch !== undefined && record.scratch_path !== undefined) { const g = holdScratch; holdScratch = undefined; held.scratch = true; return g }
      return undefined
    })
    const wrap = (s: Store): Store => { wrapped = inner(s); return wrapped }
    const h = await dispatchHarness({ scratch, wrapStore: wrap })
    try {
      assert.ok(wrapped)
      const policy = new ApprovalPolicyService({ ...h.f, store: wrapped, scopeRootFor: async w => w, fallbackWorkspace: '/repo' })
      const expected = taskScratch('/scratch', h.task.task_id)
      const redLines = [{ pattern: 'terraform destroy*', label: '销毁基础设施' }]
      let setting: Promise<unknown>
      let delivering: Promise<void>
      if (first === '红线先写、草稿记录后到') {
        setting = policy.setTaskRedLines(h.task.task_id, redLines)
        for (let i = 0; i < 100 && !held.redLines; i++) await sleep(2)
        assert.ok(held.redLines, '红线写入卡在落盘前')
        const sent = await h.send('m-1', '@codex 干活')
        assert.ok(sent.ok)
        delivering = h.elapse()
        await sleep(30)
        releaseRedLines()
      } else {
        const sent = await h.send('m-1', '@codex 干活')
        assert.ok(sent.ok)
        delivering = h.elapse()
        for (let i = 0; i < 100 && !held.scratch; i++) await sleep(2)
        assert.ok(held.scratch, '草稿记录写入卡在落盘前')
        setting = policy.setTaskRedLines(h.task.task_id, redLines)
        await sleep(30)
        releaseScratch()
      }
      ok(await setting as never)
      await delivering
      for (let i = 0; i < 5; i++) { await sleep(2); await h.dispatch.idle() }
      const t = h.f.store.get('tasks', h.task.task_id)!
      assert.equal(t.scratch_path, expected, '草稿记录没被红线写入覆盖掉')
      assert.ok((t.red_lines ?? []).some(l => l.pattern === 'terraform destroy*'), '红线没被草稿记录写入覆盖掉')
      const d = h.f.store.list('dispatches').at(-1)!
      assert.equal(d.workspace_path, expected)
      assert.deepEqual(scratch.created, [expected])
    } finally { await h.f.close() }
  })
}
