/**
 * F038-CODE-009（DR-003 / NFR-004）—— 新建页草稿的本机记忆：按入口各一份、切走再回不丢、发送后清掉、坏存储回空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { draftKeyOf, readDraft, writeDraft } from '../src/client/views/new-entry/new-entry-draft.ts'

class MemoryStorage {
  readonly data = new Map<string, string>()
  getItem(k: string): string | null { return this.data.get(k) ?? null }
  setItem(k: string, v: string): void { this.data.set(k, v) }
  removeItem(k: string): void { this.data.delete(k) }
}

test('按入口各存一份：新建任务 / 独立会话 / 每个任务各自的任务内会话互不覆盖', () => {
  const s = new MemoryStorage()
  const contexts = [{ kind: 'task' }, { kind: 'room' }, { kind: 'room', taskId: 'T1' }, { kind: 'room', taskId: 'T2' }] as const
  contexts.forEach((c, i) => { writeDraft(s, c, `草稿 ${String(i)}`) })
  assert.equal(new Set(contexts.map(draftKeyOf)).size, 4)
  contexts.forEach((c, i) => { assert.equal(readDraft(s, c), `草稿 ${String(i)}`) })
})

test('切走再回来草稿还在（写入后重新读取）；发送成功后写空串即清掉', () => {
  const s = new MemoryStorage()
  writeDraft(s, { kind: 'task' }, '修 README')
  assert.equal(readDraft(s, { kind: 'task' }), '修 README')
  writeDraft(s, { kind: 'task' }, '')
  assert.equal(readDraft(s, { kind: 'task' }), '')
  assert.equal(s.data.size, 0, '清掉的是键，不是留个空串')
})

test('坏存储 / 坏值回空：读抛错、值不是字符串、存储缺席都按空草稿；写抛错不抛出', () => {
  const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
  assert.equal(readDraft(broken, { kind: 'task' }), '')
  assert.doesNotThrow(() => { writeDraft(broken, { kind: 'task' }, 'x') })
  assert.doesNotThrow(() => { writeDraft(broken, { kind: 'task' }, '') })
  assert.equal(readDraft({ getItem: () => 42 as never, setItem: () => undefined, removeItem: () => undefined }, { kind: 'task' }), '')
  assert.equal(readDraft(undefined, { kind: 'task' }), '')
  assert.doesNotThrow(() => { writeDraft(undefined, { kind: 'task' }, 'x') })
})

// F056 T018 / F056-CODE-006 (DR-002)：按目标项目（全局范围 + 表单手选项目）隔离新建草稿与附件。
test('接线：新建页初始化读草稿、变更即写、发送成功后清', () => {
  const src = readFileSync(new URL('../src/client/views/new-entry/new-entry-pane.tsx', import.meta.url), 'utf8')
  assert.match(src, /useState\(\(\) => readDraft\(storage\(\), context, draftScope\)\)/u)
  assert.match(src, /setGoal\(text\)\s+writeDraft\(storage\(\), context, text, draftScope\)/u)
  assert.match(src, /onGoal=\{text => \{ editGoal\(text\)/u)
  assert.match(src, /editGoal\(applied\.template\)/u)
  assert.doesNotMatch(src, /writeDraft\(storage\(\), context, goal, draftScope\)/u, '切换目标时不得自动写入旧正文')
  assert.match(src, /writeDraft\(storage\(\), context, '', draftScope\); defaultAttachmentDrafts\.clear\(context, draftScope\)/u)
})
