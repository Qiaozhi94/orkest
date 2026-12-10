/**
 * F015 T012：`handoff` 的交付件声明（spec FR-005 / IR-005 / DR-004；design §4「`handoff` 的 `outputs` 参数」；AC-006）。
 *
 * - schema 新增可选 `outputs`（数组 ≤ 20，每项 path + 可选 title），其余入参与 F005 相同；
 * - 调用时只拒与时机无关的：invalid_path / outside_workspace / is_directory / symlink / no_task；**不存在的路径先接纳**；
 * - 声明随该次调用记在 HandoffSuggestion.declared_outputs（不写 ExecutionRef）；建议被拒时声明照样记下；
 * - 应答文本逐条列出被拒项；没有 outputs 的调用行为与 F005 完全一致（仍回「已记录」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { HostToolCall } from '@qiaozhi/orkest-contracts'
import { executionIdOf, handoffSuggestionIdOf } from '@qiaozhi/orkest-core-domain'

import { HandoffIntake } from '../src/logic.ts'
import { effectiveDeclaredOutputs } from '../src/handoff-outputs.ts'
import { createScratchPort } from '../src/scratch-port.ts'
import { CLAUDE, DEFAULT_FACTS, dispatchHarness } from './support/dispatch-harness.ts'
import { delivered } from './support/mode-harness.ts'

type H = Awaited<ReturnType<typeof dispatchHarness>>

const call = (executionId: string, callSeq: number, args: unknown): HostToolCall => ({ executionId, toolName: 'handoff', callSeq, args, via: 'callback' })
/** 「实现」节点之后合法的建议：交给检视（F033 出边）；outputs 按需附上。 */
const done = (outputs?: unknown) => ({ action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'verify', instruction: '请检视', reason: '做完了', ...(outputs === undefined ? {} : { outputs }) })

async function setup(): Promise<{ h: H; intake: HandoffIntake; ws: string; cleanup(): Promise<void> }> {
  // F043（design §8 第三种改法）：以临时目录为草稿根的真实落盘端口；无项目任务的工作目录 = 根/task-<id>。
  const root = await mkdtemp(join(tmpdir(), 'f015-ws-'))
  const h = await dispatchHarness({ f005: { facts: () => DEFAULT_FACTS }, scratch: createScratchPort(() => ({ ok: true, path: root })) })
  const ws = join(root, `task-${h.task.task_id}`)
  const outside = await mkdtemp(join(tmpdir(), 'f015-out-'))
  await mkdir(join(ws, 'docs'), { recursive: true })
  await writeFile(join(ws, 'docs', 'plan.md'), '# 计划\n')
  await mkdir(join(ws, 'dist'))
  await writeFile(join(outside, 'secret.json'), '{}')
  await symlink(join(outside, 'secret.json'), join(ws, 'link.json'))
  await symlink(outside, join(ws, 'escape'))
  const intake = new HandoffIntake({ ...h.f, comboFacts: async () => DEFAULT_FACTS, isReady: () => true, fallbackWorkspace: ws })
  return { h, intake, ws, cleanup: async () => { await h.f.close(); await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) } }
}

test('schema：outputs 为可选数组（≤ 20，每项 path 必填、title 可选），其余入参不变', () => {
  const intake = new HandoffIntake({ comboFacts: async () => [], isReady: () => true } as never)
  const schema = intake.registration().specs[0]!.inputSchema as { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean }
  assert.deepEqual(Object.keys(schema.properties).sort(), ['action', 'combo_ref', 'evidence', 'instruction', 'mode', 'outputs', 'reason'], 'F016 追加 evidence（锁定扩大）')
  assert.deepEqual(schema.required, ['action', 'reason'])
  assert.equal(schema.additionalProperties, false)
  const outputs = schema.properties.outputs as { type: string; maxItems: number; items: { required: string[]; properties: Record<string, unknown> } }
  assert.equal(outputs.type, 'array')
  assert.equal(outputs.maxItems, 20)
  assert.deepEqual(outputs.items.required, ['path'])
  assert.deepEqual(Object.keys(outputs.items.properties).sort(), ['path', 'title'])
})

test('调用时的判定：合法与「还不存在」先接纳，invalid_path / outside_workspace / is_directory / symlink 被拒；记在 HandoffSuggestion 上', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const verdict = await s.intake.onCall(call(exe, 1, done([
      { path: 'docs/plan.md', title: '计划' }, { path: 'docs/later.md' }, { path: './docs/plan.md', title: '计划 v2' },
      { path: '' }, { path: '/etc/passwd' }, { path: '../x.md' }, { path: 'a\u0000b' },
      { path: 'dist' }, { path: 'link.json' }, { path: 'escape/secret.json' },
    ])))
    assert.equal(verdict.ok, true)
    const rec = s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.deepEqual(rec?.declared_outputs?.accepted, [{ path: 'docs/plan.md', title: '计划 v2' }, { path: 'docs/later.md' }], '去重保留最后一次的标题；不存在的路径先接纳')
    assert.deepEqual(rec?.declared_outputs?.rejected.map(r => [r.path, r.reason]), [
      ['', 'invalid_path'], ['/etc/passwd', 'invalid_path'], ['../x.md', 'invalid_path'], ['a\u0000b', 'invalid_path'],
      ['dist', 'is_directory'], ['link.json', 'symlink'], ['escape/secret.json', 'outside_workspace'],
    ])
    assert.equal(s.h.f.store.get('executions', exe)?.['declared_outputs' as never], undefined, '不写 ExecutionRef')
    assert.match(verdict.text, /已记录/u)
    assert.match(verdict.text, /link\.json/u)
    assert.match(verdict.text, /符号链接/u)
    assert.match(verdict.text, /docs\/later\.md/u, '接纳的交付件在应答里说明将于本轮结束时登记')
  } finally { await s.cleanup() }
})

test('建议被拒时同一调用里的 outputs 仍算数；应答带被拒原因与交付件说明', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const verdict = await s.intake.onCall(call(exe, 1, { action: 'next_member', combo_ref: 'nope/x/y/z', mode: 'verify', instruction: 'i', reason: 'r', outputs: [{ path: 'docs/plan.md' }] }))
    assert.equal(verdict.ok, false)
    const rec = s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.equal(rec?.verdict, 'rejected')
    assert.deepEqual(rec?.declared_outputs?.accepted, [{ path: 'docs/plan.md' }])
    assert.match(verdict.text, /docs\/plan\.md/u)
  } finally { await s.cleanup() }
})

test('多次调用：有效声明取全部调用的并集（不论 verdict），同一路径以最后一次的标题为准', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    await s.intake.onCall(call(exe, 1, done([{ path: 'docs/plan.md', title: 'v1' }, { path: 'docs/a.md' }])))
    await s.intake.onCall(call(exe, 2, { action: 'next_member', combo_ref: CLAUDE.comboRef, mode: 'verify', instruction: 'i', reason: 'r', outputs: [{ path: 'docs/plan.md', title: 'v2' }] }))
    await s.intake.onCall(call(exe, 3, done()))
    const effective = effectiveDeclaredOutputs(s.h.f.store.list('handoff_suggestions'), exe)
    assert.deepEqual(effective, [{ path: 'docs/plan.md', title: 'v2' }, { path: 'docs/a.md' }])
  } finally { await s.cleanup() }
})

test('独立 Room（无任务）的派工：outputs 全部以 no_task 拒绝，应答说明独立 Room 不登记产出', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    await s.h.f.store.put('dispatches', { ...s.h.f.store.get('dispatches', d.dispatch_id)!, task_id: undefined } as never)
    // F011：「是否有任务」按有效任务（Room 现属任务）判——独立 Room 即 Room 不属于任务。
    const { task_id: _t, ...independent } = s.h.f.store.get('rooms', d.room_id)!
    await s.h.f.store.put('rooms', independent)
    const exe = executionIdOf(d.dispatch_id)
    const verdict = await s.intake.onCall(call(exe, 1, done([{ path: 'docs/plan.md' }])))
    const rec = s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.deepEqual(rec?.declared_outputs, { accepted: [], rejected: [{ path: 'docs/plan.md', reason: 'no_task' }] })
    assert.match(verdict.text, /独立 Room 不登记产出/u)
  } finally { await s.cleanup() }
})

test('不带 outputs 的调用行为不变：回「已记录」，记录里没有 declared_outputs', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    assert.deepEqual(await s.intake.onCall(call(exe, 1, done())), { ok: true, text: '已记录' })
    assert.equal(s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))?.declared_outputs, undefined)
  } finally { await s.cleanup() }
})

test('outputs 形状不对（不是数组 / 项不是对象 / path 不是字符串 / 超过 20 项）：不合法项按 invalid_path 拒，不影响建议本身', async () => {
  const s = await setup()
  try {
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    const many = Array.from({ length: 22 }, (_, i) => ({ path: `docs/f${i}.md` }))
    const v = await s.intake.onCall(call(exe, 1, done([...many, 'x', { path: 3 }])))
    assert.equal(v.ok, true)
    const rec = s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.equal(rec?.declared_outputs?.accepted.length, 20)
    assert.equal(rec?.declared_outputs?.rejected.length, 4)
    await s.intake.onCall(call(exe, 2, done('docs/plan.md')))
    assert.deepEqual(s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 2))?.declared_outputs, { accepted: [], rejected: [{ path: 'docs/plan.md', reason: 'invalid_path' }] })
  } finally { await s.cleanup() }
})

test('F012：产出按派工的目录校验，不按全局目录；交付窗口内（还没 submitted）也一样', async () => {
  const s = await setup()
  const projectDir = await mkdtemp(join(tmpdir(), 'f012-ws-'))
  try {
    await mkdir(join(projectDir, 'only-in-project'))
    await writeFile(join(projectDir, 'project-file.md'), 'x')
    const d = await delivered(s.h, 'm-1', 'implement')
    const exe = executionIdOf(d.dispatch_id)
    await s.h.f.store.put('dispatches', { ...s.h.f.store.get('dispatches', d.dispatch_id)!, workspace_path: projectDir })
    await s.intake.onCall(call(exe, 1, done([{ path: 'only-in-project' }, { path: 'project-file.md' }, { path: 'dist' }])))
    const rec = s.h.f.store.get('handoff_suggestions', handoffSuggestionIdOf(exe, 1))
    assert.deepEqual(rec?.declared_outputs?.rejected.map(r => [r.path, r.reason]), [['only-in-project', 'is_directory']], '按项目目录判；dist 只在全局目录里是目录，这里不算')
    assert.deepEqual(rec?.declared_outputs?.accepted.map(o => o.path), ['project-file.md', 'dist'])
  } finally { await s.cleanup(); await rm(projectDir, { recursive: true, force: true }) }
})
