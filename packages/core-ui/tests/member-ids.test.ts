/**
 * F038-CODE-029（#39 / F011-CODE-002）—— 成员会话清单读取控制器：`covered` 采集、请求世代、300ms 防抖。
 * 去掉任一项，对应用例变红（F011-CODE-002 的窗口：刚出现在目录里的成员会话，在覆盖它的清单回来前不能被当成非成员）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { MEMBER_IDS_DEBOUNCE_MS, startMemberIds } from '../src/client/views/threads/member-ids-core.ts'
import type { MemberIdsTimers } from '../src/client/views/threads/member-ids-core.ts'
import { nativeOpenable } from '../src/client/views/threads/native-model.ts'
import type { MemberIds } from '../src/client/views/threads/native-model.ts'

class FakeTimers implements MemberIdsTimers {
  now = 0
  readonly pending = new Map<number, { at: number; fn: () => void }>()
  #n = 0
  set(fn: () => void, ms: number): number { const id = ++this.#n; this.pending.set(id, { at: this.now + ms, fn }); return id }
  clear(h: unknown): void { this.pending.delete(h as number) }
  advance(ms: number): void {
    this.now += ms
    for (const [id, t] of Array.from(this.pending)) if (t.at <= this.now) { this.pending.delete(id); t.fn() }
  }
}

function harness() {
  const timers = new FakeTimers()
  let directory: string[] = ['n1']
  let listener: (() => void) | undefined
  const calls: { resolve: (ids: string[]) => void; reject: (e: Error) => void; coveredAtCall: string[] }[] = []
  const states: MemberIds[] = []
  const stop = startMemberIds({
    api: { memberSessionIds: () => new Promise((resolve, reject) => { calls.push({ resolve: ids => { resolve({ ids }) }, reject, coveredAtCall: [...directory] }) }) },
    subscribeList: l => { listener = l; return () => { listener = undefined } },
    currentIds: () => directory,
    onChange: s => { states.push(s) },
    timers,
  })
  return { timers, calls, states, stop, dirChange: (ids: string[]) => { directory = ids; listener?.() }, hasListener: () => listener !== undefined }
}
const flush = (): Promise<void> => new Promise(r => { setImmediate(r) })
const last = (s: MemberIds[]): MemberIds | undefined => s.at(-1)

test('covered 采集：清单只覆盖「发请求那一刻」目录里已有的会话——之后才出现的目录项在新清单回来前不可打开', async () => {
  const h = harness()
  h.calls[0]!.resolve(['ses_member'])
  await flush()
  const first = last(h.states)
  assert.equal(first?.state, 'ready')
  assert.equal(nativeOpenable('n1', first!, undefined), true, '发请求时已在目录里的普通会话可开')
  h.dirChange(['n1', 'n_new'])   // 目录里新出现 n_new（可能是刚开跑的成员会话）
  assert.equal(nativeOpenable('n_new', first!, undefined), false, '新清单回来之前，n_new 不可开（去掉 covered 采集这条会红）')
  h.timers.advance(MEMBER_IDS_DEBOUNCE_MS)
  h.calls[1]!.resolve(['ses_member', 'n_new'])
  await flush()
  assert.equal(nativeOpenable('n_new', last(h.states)!, undefined), false, '新清单把它标成成员 → 仍不可开')
  const fin = last(h.states)
  assert.equal(fin?.state === 'ready' && fin.covered?.has('n_new'), true, '新清单覆盖了 n_new')
  h.stop()
})

test('请求世代：旧请求晚返回不覆盖新清单（去掉世代号这条会红）', async () => {
  const h = harness()
  h.dirChange(['n1', 'x'])
  h.timers.advance(MEMBER_IDS_DEBOUNCE_MS)   // 第二次请求
  assert.equal(h.calls.length, 2)
  h.calls[1]!.resolve(['member_new'])        // 新请求先回
  await flush()
  h.calls[0]!.resolve([])                    // 旧请求晚回：不应覆盖
  await flush()
  const s = last(h.states)
  assert.equal(s?.state === 'ready' && s.ids.has('member_new'), true, '仍是新清单')
  h.stop()
})

test('读失败：旧请求的失败也不覆盖新清单；失败带原因（空消息兜底）', async () => {
  const h = harness()
  h.dirChange(['n1', 'x'])
  h.timers.advance(MEMBER_IDS_DEBOUNCE_MS)
  h.calls[1]!.resolve(['m'])
  await flush()
  h.calls[0]!.reject(new Error('旧请求超时'))
  await flush()
  assert.equal(last(h.states)?.state, 'ready')
  const h2 = harness()
  h2.calls[0]!.reject(new Error(''))
  await flush()
  assert.deepEqual(last(h2.states), { state: 'unknown', reason: '读取失败' })
  h.stop(); h2.stop()
})

test('防抖：目录连续变化只发一次请求，等 300ms 静默后再发（去掉防抖这条会红）', async () => {
  const h = harness()
  h.calls[0]!.resolve([])
  await flush()
  for (const dir of [['n1', 'a'], ['n1', 'a', 'b'], ['n1', 'a', 'b', 'c']]) { h.dirChange(dir); h.timers.advance(100) }
  assert.equal(h.calls.length, 1, '静默期内不发新请求')
  h.timers.advance(MEMBER_IDS_DEBOUNCE_MS)
  assert.equal(h.calls.length, 2, '静默 300ms 后只发一次')
  assert.deepEqual(h.calls[1]!.coveredAtCall, ['n1', 'a', 'b', 'c'], '请求按最新目录采集 covered')
  h.stop()
})

test('停止后：取消订阅、清掉待发的防抖、晚到的响应被丢弃', async () => {
  const h = harness()
  h.dirChange(['n1', 'x'])
  h.stop()
  assert.equal(h.hasListener(), false)
  assert.equal(h.timers.pending.size, 0)
  const before = h.states.length
  h.calls[0]!.resolve(['m'])
  await flush()
  assert.equal(h.states.length, before)
})

test('接线：会话面与搜索都经 useMemberIds（共用 startMemberIds），不各自再算一份', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/views/threads/${rel}`, import.meta.url), 'utf8')
  assert.match(read('member-ids.ts'), /startMemberIds\(\{ api, subscribeList, currentIds, onChange: setMember \}\)/u)
  assert.match(read('native-search.ts'), /useMemberIds\(api, subscribeList, currentIds\)/u)
  assert.match(read('threads-surface.tsx'), /useMemberIds\(api, subscribeList, currentIds\)/u)
})
