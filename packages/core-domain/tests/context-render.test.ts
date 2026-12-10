/**
 * F033 T038（`FR-014`, `AC-014`）：每次交付在「本次指令」段标题写明行为与期待，由已落盘的 `mode` 确定性推出（行为档案的
 * promptNote），续派同一会话时也写。没有 mode 的派工（F003 历史）照旧只写「本次指令：」。
 * F033 T064（`FR-019`, `AC-019`）：带了指令以外的任务材料时，开头先写「以本次指令为准」与本次要做的事（BUG-20260929013）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_PROFILE, INSTRUCTION_FIRST_NOTE, WORK_MODES, renderContext } from '../src/index.ts'
import type { ContextRef } from '../src/index.ts'

const refs: ContextRef[] = [
  { kind: 'task', id: 'tsk', role: 'goal', delivery: 'in_session' },
  { kind: 'instruction', id: 'msg', role: 'instruction', delivery: 'rendered' },
]
const textOf = (r: ContextRef) => (r.kind === 'instruction' ? '请检视三件套' : '目标')
/** 目标已在会话里（续派）：仍算带了任务材料，开头有指令优先说明。 */
const LEAD = `${INSTRUCTION_FIRST_NOTE}\n本次要做的事：请检视三件套\n\n`

test('指令段标题带行为说明：检视写明只读与通过 / 不通过', () => {
  assert.equal(renderContext(refs, textOf, 'verify'), `${LEAD}本次指令（${BEHAVIOR_PROFILE.verify.promptNote}）：\n请检视三件套`)
  assert.match(renderContext(refs, textOf, 'verify'), /本次指令（检视：只读，给出通过 \/ 不通过与依据）：/u)
})

test('每个行为都由 mode 确定性推出；续派（只有指令是 rendered）也写', () => {
  for (const m of WORK_MODES) assert.ok(renderContext(refs, textOf, m).startsWith(`${LEAD}本次指令（${BEHAVIOR_PROFILE[m].promptNote}）：`), m)
})

test('没有 mode → 照旧「本次指令：」', () => {
  assert.equal(renderContext(refs, textOf), `${LEAD}本次指令：\n请检视三件套`)
})

const GOAL = '当前项目接下来做什么呢'
const NARROW = '只改 F014 的 L12 / L13 两处\n其余不动。'
const longTask: ContextRef[] = [
  { kind: 'task', id: 'tsk', role: 'goal', delivery: 'rendered' },
  { kind: 'message', id: 'm1', role: 'history', delivery: 'rendered' },
  { kind: 'instruction', id: 'msg', role: 'instruction', delivery: 'rendered' },
]
const longText = (r: ContextRef) => (r.kind === 'instruction' ? NARROW : r.kind === 'task' ? GOAL : '先盘点一下')

test('FR-019：长任务里开头先写以本次指令为准与本次要做的事，其后段落顺序不变、末尾仍是完整指令', () => {
  const text = renderContext(longTask, longText, 'plan')
  assert.ok(text.startsWith(`${INSTRUCTION_FIRST_NOTE}\n本次要做的事：只改 F014 的 L12 / L13 两处\n\n任务目标：\n${GOAL}`), text)
  assert.ok(text.indexOf('任务目标：') < text.indexOf('此前的用户消息：'), text)
  assert.ok(text.endsWith(NARROW), text)
})

test('FR-019：摘要取首个非空行，超过 120 字截断加「…」', () => {
  const long = '改'.repeat(130)
  const text = renderContext(longTask, r => (r.kind === 'instruction' ? `\n  \n${long}\n第二行` : '目标'))
  assert.ok(text.includes(`本次要做的事：${'改'.repeat(120)}…\n`), text)
  assert.ok(text.endsWith(`${long}\n第二行`), text)
})

test('FR-019：只有指令、只有指令与协作元信息、goal_echo、指令为空时不加', () => {
  const only: ContextRef[] = [{ kind: 'instruction', id: 'msg', role: 'instruction', delivery: 'rendered' }]
  assert.equal(renderContext(only, textOf), '本次指令：\n请检视三件套')
  const withMeta: ContextRef[] = [{ kind: 'collab_meta', id: 'cms', role: 'collab_meta', delivery: 'rendered' }, ...only]
  assert.ok(!renderContext(withMeta, textOf).includes(INSTRUCTION_FIRST_NOTE))
  const echo: ContextRef[] = [{ kind: 'task', id: 'tsk', role: 'goal', delivery: 'rendered' }, { kind: 'instruction', id: 'msg', role: 'instruction', delivery: 'rendered', goal_echo: true }]
  assert.ok(!renderContext(echo, r => (r.kind === 'instruction' ? '（即任务目标）' : GOAL)).includes(INSTRUCTION_FIRST_NOTE))
  assert.ok(!renderContext(longTask, r => (r.kind === 'instruction' ? ' \n ' : GOAL)).includes(INSTRUCTION_FIRST_NOTE))
  const omitted: ContextRef[] = [{ kind: 'task', id: 'tsk', role: 'goal', delivery: 'omitted' }, ...only]
  assert.ok(!renderContext(omitted, textOf).includes(INSTRUCTION_FIRST_NOTE))
})
