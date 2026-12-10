/**
 * F038-CODE-033 / CODE-019③ —— 原生会话创建时间的客户端取数（纯函数）：
 * 候选只含通过成员会话判定的原生会话（#39）；只请求缺失且近期没试过的 id；响应只并入有值的行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { CREATED_AT_RETRY_MS, createdAtRequestOf, mergeCreatedAt, nativeCreatedAtCandidates } from '../src/client/views/threads/native-created-at.ts'
import type { MemberIds, NativeSessionList } from '../src/client/views/threads/native-model.ts'

const row = (id: string, over: Partial<NativeSessionList['byId'][string]> = {}) => ({ id, displayTitle: id, running: false, blank: false, updatedAt: 0, ...over })
const list: NativeSessionList = {
  phase: 'ready',
  ids: ['n1', 'ses_member', 'sub1', 'n_new'],
  byId: { n1: row('n1'), ses_member: row('ses_member'), sub1: row('sub1', { origin: 'subagent' }), n_new: row('n_new') },
}
const ready: MemberIds = { state: 'ready', ids: new Set(['ses_member']), covered: new Set(['n1', 'ses_member', 'sub1']) }

test('候选只含通过成员会话判定的原生会话：成员 / 子代理 / 清单未覆盖的新目录项都不请求（#39）', () => {
  assert.deepEqual(nativeCreatedAtCandidates(list, ready), ['n1'])
})

test('成员清单未知（读不到 / 还在读）或目录未就绪：一个都不请求', () => {
  assert.deepEqual(nativeCreatedAtCandidates(list, { state: 'unknown' }), [])
  assert.deepEqual(nativeCreatedAtCandidates(undefined, ready), [])
})

test('只请求缺失且近期没试过的 id；已知的不重发；试过读不到的等重试间隔后再试', () => {
  const tried = new Map<string, number>([['b', 1_000]])
  const base = { candidates: ['a', 'b', 'c'], known: { a: 5 }, tried, now: 2_000 }
  assert.deepEqual(createdAtRequestOf(base), ['c'], 'a 已知、b 刚试过')
  assert.deepEqual(createdAtRequestOf({ ...base, now: 1_000 + CREATED_AT_RETRY_MS }), ['b', 'c'], '间隔到了 b 可再试')
  assert.deepEqual(createdAtRequestOf({ ...base, candidates: ['a'] }), [], '全部已知 → 不发请求')
})

test('并入响应：只收有值的行；无变化返回原对象', () => {
  const known = { a: 1 }
  assert.equal(mergeCreatedAt(known, [{ sessionId: 'a', createdAt: 1 }, { sessionId: 'b' }]), known)
  assert.deepEqual(mergeCreatedAt(known, [{ sessionId: 'b', createdAt: 2 }, { sessionId: 'c' }]), { a: 1, b: 2 })
})

test('接线：会话面经 useNativeCreatedAt 取数，取数只经 nativeCreatedAtCandidates 过滤（删掉过滤即红）', () => {
  const surface = readFileSync(new URL('../src/client/views/threads/threads-surface.tsx', import.meta.url), 'utf8')
  assert.match(surface, /useNativeCreatedAt\(api, list, member\)/u)
  assert.doesNotMatch(surface, /api\.nativeCreatedAt\(/u, '会话面不得自己请求（绕过候选过滤与去重）')
  const hook = readFileSync(new URL('../src/client/views/threads/use-native-created-at.ts', import.meta.url), 'utf8')
  assert.match(hook, /createdAtRequestOf\(\{ candidates: nativeCreatedAtCandidates\(list, member\)/u)
})
