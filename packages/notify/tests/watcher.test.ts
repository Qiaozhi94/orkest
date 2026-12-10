/**
 * F020 T008（FR-001 / FR-002 / NFR-002 / AC-001）：Watcher —— 首次启用的基线、去向随记录一次写入后才推送、未确认补记、
 * 正在查看即已读、未知提醒码只跳过它、启动清理。重启相关的用例（三种启动判据、对账、跨重启同一次出现）见 `restart.test.ts`。
 *
 * 约定（T004）：`orkestAttention.current()` 在 Core 就绪前抛错，`changes()` 就绪时先产出一次——Watcher 在第一拍之后才读。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { desktopNotice } from '../src/desktop-copy.ts'
import { FakeAttention, FakeClock, MINUTE, flaky, focusedPage, item, startWatcher, withStore } from './support/watcher-harness.ts'

test('首次启用：已在场的强提醒只记基线（不投递、不计未读），弱提醒不记；写 meta', async () => {
  await withStore(async open => {
    const store = await open()
    const attention = new FakeAttention()
    attention.items = [item('waiting_approval:dsp_1'), item('done:dsp_2', { code: 'member_done_discussion', weak: true })]
    const clock = new FakeClock()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    const records = store.notifications()
    assert.equal(records.length, 1)
    assert.equal(records[0]?.delivery, 'baseline')
    assert.equal(records[0]?.seq, 1)
    assert.equal(w.rec.delivered.length, 0)
    assert.ok(store.meta()?.first_enabled_at)
    await w.stop()
  })
})

test('送达确认：5 秒内没有 ack 补记 unconfirmed；已 ack 的不动；投递去向从不改', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    attention.items = [item('waiting_approval:dsp_1'), item('waiting_approval:dsp_2', { ref: { kind: 'dispatch', id: 'dsp_2' } })]
    attention.tick()
    await w.idle()
    const acked = w.rec.delivered[0]!.record
    await store.update(acked.id, { ack_at: new Date(clock.now).toISOString(), ack_result: 'shown' })
    clock.advance(5000)
    await w.idle()
    const byId = new Map(store.notifications().map(r => [r.id, r]))
    assert.equal(byId.get(acked.id)?.ack_result, 'shown')
    const other = w.rec.delivered[1]!.record
    assert.equal(byId.get(other.id)?.ack_result, 'unconfirmed')
    assert.equal(byId.get(other.id)?.delivery, 'in_app')
    await w.stop()
  })
})

test('正在查看该 Room → 写入即已读；过不了 schema 的未知提醒码只跳过它并 warn，同一拍其它提醒照常', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock, { viewing: { roomId: 'rom_1' } })] })
    attention.items = [
      item('mystery:dsp_3', { code: 'brand_new_code' as never, roomId: 'rom_2' }),
      item('waiting_approval:dsp_1'),
      item('failed:dsp_4', { code: 'failed', roomId: 'rom_2', ref: { kind: 'dispatch', id: 'dsp_4' } }),
    ]
    attention.tick()
    await w.idle()
    const byKey = new Map(store.notifications().map(r => [r.source_key, r]))
    assert.equal(byKey.get('waiting_approval:dsp_1')?.delivery, 'viewing')
    assert.equal(byKey.get('waiting_approval:dsp_1')?.read_via, 'viewing')
    assert.equal(byKey.has('mystery:dsp_3'), false, '过不了 schema 的未知码不落盘')
    assert.equal(byKey.get('failed:dsp_4')?.delivery, 'in_app', '同一拍里的其它提醒照常处理')
    assert.equal(w.rec.delivered.length, 1, '正在查看的不投递')
    assert.match(w.rec.warns.join('\n'), /brand_new_code/)
    await w.stop()
  })
})

test('启动时清理过期记录（已结束且早于 30 天）', async () => {
  await withStore(async open => {
    let store = await open()
    const clock = new FakeClock()
    const pages = { current: [focusedPage(clock)] }
    const attention = new FakeAttention()
    let w = await startWatcher(store, attention, clock, pages)
    attention.items = [item('waiting_approval:dsp_1')]
    attention.tick()
    await w.idle()
    attention.items = []
    attention.tick()
    await w.idle()
    await w.stop()
    store = await open()
    clock.advance(31 * 24 * 60 * MINUTE)
    w = await startWatcher(store, new FakeAttention(), clock, pages)
    assert.equal(store.notifications().length, 0)
    await w.stop()
  })
})

// —— 批量与并发（design §8；F020-CODE-004）——

test('单拍 20 条新提醒（多 Room、多键）：全部落记录、各自 seq 1、id 互异，每条恰投一次', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    attention.items = Array.from({ length: 20 }, (_, i) => item(`waiting_approval:dsp_${String(i)}`, {
      roomId: `rom_${String(i % 5)}`, ref: { kind: 'dispatch', id: `dsp_${String(i)}` },
    }))
    attention.tick()
    await w.idle()
    const records = store.notifications()
    assert.equal(records.length, 20)
    assert.equal(new Set(records.map(r => r.id)).size, 20, 'id 互异')
    assert.equal(new Set(records.map(r => r.source_key)).size, 20)
    for (const r of records) assert.equal(r.seq, 1)
    assert.equal(w.rec.delivered.length, 20)
    assert.deepEqual(new Set(w.rec.delivered.map(d => d.record.id)), new Set(records.map(r => r.id)), '每条恰投一次')
    for (const d of w.rec.delivered) {
      assert.equal(d.record.delivery, 'in_app')
      assert.deepEqual(d.mergedIds, [d.record.id])
    }
    await w.stop()
  })
})

test('同一拍同一 Room 三条桌面去向：头条开组，后两条 merged_into 指头条；deliver 收到的 mergedIds 依次为 1 / 2 / 3 条全组', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock, { focused: false })] })
    attention.items = [1, 2, 3].map(n => item(`waiting_approval:dsp_${String(n)}`, { ref: { kind: 'dispatch', id: `dsp_${String(n)}` } }))
    attention.tick()
    await w.idle()
    assert.equal(w.rec.delivered.length, 3)
    const [head, second, third] = w.rec.delivered.map(d => d.record)
    const byId = new Map(store.notifications().map(r => [r.id, r]))
    for (const r of [head, second, third]) assert.equal(byId.get(r!.id)?.delivery, 'desktop')
    assert.equal(byId.get(head!.id)?.merged_into, undefined, '头条开组')
    assert.equal(byId.get(second!.id)?.merged_into, head!.id)
    assert.equal(byId.get(third!.id)?.merged_into, head!.id)
    assert.deepEqual(w.rec.delivered.map(d => d.mergedIds), [
      [head!.id],
      [head!.id, second!.id],
      [head!.id, second!.id, third!.id],
    ])
    await w.stop()
  })
})

test('同一派工三次出现（在 → 不在 → 在 → 不在 → 在）：seq 1 / 2 / 3，前两条已结束、第三条未结束，各投一次', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock)] })
    for (const present of [true, false, true, false, true]) {
      attention.items = present ? [item('waiting_approval:dsp_1')] : []
      attention.tick()
      await w.idle()
    }
    const bySeq = [...store.notifications()].sort((a, b) => a.seq - b.seq)
    assert.deepEqual(bySeq.map(r => r.seq), [1, 2, 3])
    assert.ok(bySeq[0]?.closed_at)
    assert.ok(bySeq[1]?.closed_at)
    assert.equal(bySeq[2]?.closed_at, undefined)
    assert.deepEqual(w.rec.delivered.map(d => d.record.seq), [1, 2, 3])
    await w.stop()
  })
})

test('F020 AC-007：每次新出现都用当时 Attention 给的标题——改名后的第二次出现记新名，桌面正文也用新名', async () => {
  await withStore(async open => {
    const store = await open()
    const clock = new FakeClock()
    // 没有聚焦页面、有已授权页面：走桌面，正文按记录里的标题拼。
    const pages = { current: [focusedPage(clock, { focused: false })] }
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, pages)
    attention.items = [item('waiting_approval:dsp_1', { taskId: undefined, taskTitle: undefined, roomTitle: '原来的会话名' })]
    attention.tick()
    await w.idle()
    attention.items = []
    attention.tick()
    await w.idle()
    attention.items = [item('waiting_approval:dsp_1', { taskId: undefined, taskTitle: undefined, roomTitle: '改过名的会话' })]
    attention.tick()
    await w.idle()
    const [first, second] = [...store.notifications()].sort((a, b) => a.seq - b.seq)
    assert.equal(first?.room_title, '原来的会话名')
    assert.equal(second?.room_title, '改过名的会话')
    assert.equal(second?.delivery, 'desktop')
    assert.match(desktopNotice(second!, { detail: 'title' }).body, /改过名的会话/u)
    assert.doesNotMatch(desktopNotice(second!, { detail: 'title' }).body, /原来的会话名/u)
    await w.stop()
  })
})

test('F020-CODE-011：putFirst 抛错时撤回这次判定占的冷却名额——同 Room 下一条桌面不合并到一条从未落盘的头条', async () => {
  await withStore(async open => {
    const raw = await open()
    const store = flaky(raw, 'putFirst', 1)
    const clock = new FakeClock()
    const attention = new FakeAttention()
    const w = await startWatcher(store, attention, clock, { current: [focusedPage(clock, { focused: false })] })
    attention.items = [
      item('waiting_approval:dsp_a', { ref: { kind: 'dispatch', id: 'dsp_a' } }),
      item('waiting_approval:dsp_b', { ref: { kind: 'dispatch', id: 'dsp_b' } }),
    ]
    attention.tick()
    await w.idle()
    const b = raw.notifications().find(r => r.source_key === 'waiting_approval:dsp_b')
    assert.equal(b?.delivery, 'desktop')
    assert.equal(b?.merged_into, undefined, '头条没落盘：b 自己开组，不指向不存在的记录')
    await w.stop()
  })
})
