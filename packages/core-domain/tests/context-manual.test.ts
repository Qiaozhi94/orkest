/**
 * F004 T009：`context_manual` 判定（spec FR-007、AC-008；design §4「context_manual 的指纹」）。
 *
 * 只有「粘贴标记 + 指纹命中本次渲染的来源」判 true；指纹 = 规范化（去空白差异、统一全半角）后 ≥ 40 字符的公共子串；
 * 短于 40 字符的粘贴片段不参与比较。取向是宁可漏判。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CONTEXT_MANUAL_MIN_CHARS, classifyContextManual, pastedSegmentsOf } from '../src/index.ts'

const SOURCE = '安装前先确认 Node 版本不低于 22.19，并执行 corepack enable 启用 pnpm，否则 lockfile 会被改写。'
const PREFIX = '@claude 注意：'

function paste(text: string): { body: string; marks: { start: number; end: number }[] } {
  return { body: `${PREFIX}${text}`, marks: [{ start: PREFIX.length, end: PREFIX.length + text.length }] }
}

test('阈值是 40 个字符（可调常量，由测试锁住）', () => {
  assert.equal(CONTEXT_MANUAL_MIN_CHARS, 40)
})

test('判定表三行：手打 → false；粘贴但不命中 → false；粘贴且命中 → true', () => {
  assert.equal(classifyContextManual({ pastedSegments: [], renderedSources: [SOURCE] }), false, '手打（即使内容相同）')
  const outside = '外部文档说：Windows 上 corepack 需要管理员权限运行，否则会报 EPERM，这一点 README 里还没有提到过。'
  assert.equal(classifyContextManual({ pastedSegments: [outside], renderedSources: [SOURCE] }), false)
  assert.equal(classifyContextManual({ pastedSegments: [SOURCE], renderedSources: ['无关', SOURCE] }), true)
})

test('命中只要求 ≥ 40 字符的公共子串：粘贴了来源的一大段（前后夹着自己的话）也算', () => {
  const excerpt = SOURCE.slice(2) // 规范化后仍 ≥ 40 字符（原文里的空格会被去掉）
  assert.equal(classifyContextManual({ pastedSegments: [`我看到这段：${excerpt}，请照做`], renderedSources: [SOURCE] }), true)
})

test('阈值边界：39 字符的公共子串不算、40 字符算；短于阈值的粘贴片段不参与比较', () => {
  const base = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ' // 46 字符
  assert.equal(classifyContextManual({ pastedSegments: [`${base.slice(0, 39)}~~~~~~~~~~`], renderedSources: [base] }), false)
  assert.equal(classifyContextManual({ pastedSegments: [`${base.slice(0, 40)}~~~~~~~~~~`], renderedSources: [base] }), true)
  assert.equal(classifyContextManual({ pastedSegments: [base.slice(0, 39)], renderedSources: [base] }), false)
})

test('规范化：空白差异与全角 / 半角不影响命中', () => {
  const reformatted = SOURCE.replaceAll(' ', '  ').replaceAll('，', ',\n').replace('22.19', '２２．１９')
  assert.equal(classifyContextManual({ pastedSegments: [reformatted], renderedSources: [SOURCE] }), true)
})

test('pastedSegmentsOf 按粘贴标记切出正文片段；越界或倒置的标记被忽略', () => {
  const { body, marks } = paste(SOURCE)
  assert.deepEqual(pastedSegmentsOf(body, marks), [SOURCE])
  assert.deepEqual(pastedSegmentsOf(body, [{ start: 5, end: 2 }, { start: 0, end: body.length + 1 }]), [])
  assert.deepEqual(pastedSegmentsOf(body, undefined), [])
})
