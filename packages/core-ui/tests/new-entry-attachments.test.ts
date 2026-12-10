/**
 * F038（FR-007「附加」；CODE-006）—— 新建页「＋ 附加」的纯模型：本机文本文件附进第一条指令；个数 / 大小上限；二进制与重名拒收；围栏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { ATTACHMENT_LIMITS, attachmentSignature, bodyWithAttachments, mergeAttachments, onlyCreateDisabledReason, rejectedNoticeOf, removeAttachment, taskStartTextOf } from '../src/client/views/new-entry/attachments.ts'

const file = (name: string, text = '内容', bytes = text.length) => ({ name, text, bytes })

test('收下文本文件；没有附件时指令正文原样', () => {
  const r = mergeAttachments([], [file('a.md', '# 标题')])
  assert.deepEqual(r.attachments, [{ name: 'a.md', text: '# 标题', bytes: 4 }])
  assert.deepEqual(r.rejected, [])
  assert.equal(bodyWithAttachments('修 README', []), '修 README')
})

test('拒收并写明原因：二进制（含 NUL）、重名、超单个上限；不整批拒绝', () => {
  const first = mergeAttachments([], [file('a.md')]).attachments
  const r = mergeAttachments(first, [file('a.md'), file('bin.dat', 'x\u0000y'), file('big.log', 'x', ATTACHMENT_LIMITS.maxFileBytes + 1), file('ok.txt')])
  assert.deepEqual(r.attachments.map(a => a.name), ['a.md', 'ok.txt'])
  assert.deepEqual(r.rejected.map(x => x.name), ['a.md', 'bin.dat', 'big.log'])
  assert.match(r.rejected[0]!.reason, /同名/u)
  assert.match(r.rejected[1]!.reason, /不是文本/u)
  assert.match(r.rejected[2]!.reason, /单个文件上限/u)
})

test('个数与总大小上限', () => {
  const many = Array.from({ length: ATTACHMENT_LIMITS.maxFiles + 2 }, (_, i) => file(`f${String(i)}.txt`))
  const r = mergeAttachments([], many)
  assert.equal(r.attachments.length, ATTACHMENT_LIMITS.maxFiles)
  assert.match(r.rejected[0]!.reason, /最多附加/u)
  const big = ATTACHMENT_LIMITS.maxFileBytes
  const t = mergeAttachments([], [file('a', 'x', big), file('b', 'x', big), file('c', 'x', big)])
  assert.deepEqual(t.attachments.map(a => a.name), ['a', 'b'])
  assert.match(t.rejected[0]!.reason, /总大小超过/u)
})

test('移除按文件名', () => {
  const list = mergeAttachments([], [file('a'), file('b')]).attachments
  assert.deepEqual(removeAttachment(list, 'a').map(a => a.name), ['b'])
})

test('发送时以围栏附在正文末尾；围栏比文件里最长的反引号段更长', () => {
  const body = bodyWithAttachments('看下这个', [{ name: 'x.md', text: '```js\nconsole.log(1)\n```', bytes: 24 }, { name: 'y.txt', text: '纯文本\n', bytes: 10 }])
  assert.match(body, /^看下这个\n\n---\n附件 x\.md：\n````\n```js\nconsole\.log\(1\)\n```\n````\n\n附件 y\.txt：\n```\n纯文本\n```$/u)
})

test('拒收提示汇总成一行；没有拒收为空', () => {
  assert.equal(rejectedNoticeOf([]), undefined)
  assert.equal(rejectedNoticeOf([{ name: 'a', reason: '看起来不是文本文件' }, { name: 'b', reason: '已经附加过同名文件' }]), '未附加：a（看起来不是文本文件）；b（已经附加过同名文件）')
})

test('附件签名：没有附件为空串；内容 / 个数变了签名变；同样内容稳定；只含 [a-z0-9]（并进 clientMessageId 后仍 path-safe）', () => {
  const a = { name: 'a.md', text: '甲', bytes: 3 }
  const b = { name: 'b.md', text: '乙', bytes: 3 }
  assert.equal(attachmentSignature([]), '')
  assert.equal(attachmentSignature([a]), attachmentSignature([{ ...a }]))
  assert.notEqual(attachmentSignature([a]), attachmentSignature([a, b]))
  assert.notEqual(attachmentSignature([a]), attachmentSignature([{ ...a, text: '丙' }]))
  assert.match(attachmentSignature([a, b]), /^a[0-9a-f]+$/u)
})

test('F038-CODE-039：新建任务时目标只放用户写的目标，附件只进首派指令；没有附件不带 instruction', () => {
  const a = [{ name: 'a.md', text: '细节', bytes: 6 }]
  assert.deepEqual(taskStartTextOf('  修 README  ', []), { goal: '修 README' })
  const t = taskStartTextOf('  修 README  ', a)
  assert.equal(t.goal, '修 README', '目标不含附件')
  assert.equal(t.instruction, bodyWithAttachments('修 README', a))
  assert.match(t.instruction ?? '', /附件 a\.md/u)
})

test('F038-CODE-039：有附件时「仅创建」置灰并写明原因；没有附件可用；新建页发送路径不再把附件并进目标', () => {
  assert.equal(onlyCreateDisabledReason([]), undefined)
  assert.match(onlyCreateDisabledReason([{ name: 'a', text: 'x', bytes: 1 }]) ?? '', /仅创建不带附件/u)
  const read = (rel: string) => readFileSync(new URL(`../src/client/views/new-entry/${rel}`, import.meta.url), 'utf8')
  const pane = read('new-entry-pane.tsx')
  assert.match(pane, /store\.startTask\(\{ \.\.\.taskStartTextOf\(goal, attachments\), comboRef/u)
  assert.match(pane, /api\.createTask\(goal\.trim\(\), key, choice\.send, projectId\)/u, '仅创建只用目标')
  assert.match(pane, /createBlocked !== undefined\) \{ setError\(createBlocked\); return \}/u)
  assert.match(read('new-entry-card.tsx'), /disabled: p\.createDisabledReason !== undefined/u)
})
