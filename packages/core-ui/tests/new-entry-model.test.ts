/**
 * F038 T017（`FR-007` / `AC-007`；design §8）—— 居中新建页纯模型：三上下文文案、审批档可编辑性、动作集合、发送前校验。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { NEW_ENTRY_COPY, TIER_DEFAULT_LABEL, actionsOf, behaviorForContext, behaviorOptionsOf, blockerOf, createKeyRing, entryNoticeFor, newEntryCopy, taskStartOutcomeOf, tierChoiceOf, tierEditableOf } from '../src/client/views/new-entry/new-entry-model.ts'
import type { KeyParts } from '../src/client/views/new-entry/new-entry-model.ts'

test('三上下文文案：任务 / 独立会话 / 任务内会话', () => {
  assert.deepEqual(newEntryCopy({ kind: 'task' }), { title: '开始一个任务', placeholder: NEW_ENTRY_COPY.taskPlaceholder }, 'BUG-20261017008：任务新建页不放副标题')
  assert.equal(newEntryCopy({ kind: 'room' }).subtitle, '独立会话')
  assert.equal(newEntryCopy({ kind: 'room', taskId: 'tsk', taskTitle: '缓存调研' }).subtitle, '任务 · 缓存调研')
})

test('审批档：任务与独立会话可编辑；任务内会话随任务只读', () => {
  assert.equal(tierEditableOf({ kind: 'task' }), true)
  assert.equal(tierEditableOf({ kind: 'room' }), true)
  assert.equal(tierEditableOf({ kind: 'room', taskId: 'tsk' }), false)
})

test('可用动作：任务有发送 / 仅创建，会话只有发送', () => {
  assert.deepEqual(actionsOf({ kind: 'task' }), ['send', 'create'])
  assert.deepEqual(actionsOf({ kind: 'room' }), ['send'])
})

test('发送前校验：目标非空；发送需选组合，仅创建不需要', () => {
  assert.equal(blockerOf({ kind: 'task' }, { goal: '  ', comboRef: 'c', action: 'send' }), NEW_ENTRY_COPY.goalEmptyTask)
  assert.equal(blockerOf({ kind: 'room' }, { goal: '', comboRef: 'c', action: 'send' }), NEW_ENTRY_COPY.goalEmptyRoom)
  assert.equal(blockerOf({ kind: 'task' }, { goal: '做', comboRef: undefined, action: 'send' }), NEW_ENTRY_COPY.comboMissingTask)
  assert.equal(blockerOf({ kind: 'room' }, { goal: '聊', comboRef: undefined, action: 'send' }), NEW_ENTRY_COPY.comboMissing)
  assert.equal(blockerOf({ kind: 'task' }, { goal: '做', comboRef: undefined, action: 'create' }), undefined, '仅创建不需要组合')
  assert.equal(blockerOf({ kind: 'task' }, { goal: '做', comboRef: 'c', action: 'send' }), undefined)
})

// ---------------------------------------------------------------- F038-CODE-008 幂等键

const parts = (over: Partial<KeyParts> = {}): KeyParts => ({ goal: '修 README', tier: 'standard', behavior: 'implement', comboRef: 'codex//gpt-5', ...over })
const counter = (): (() => string) => { let n = 0; return () => `id${String(++n)}` }

test('F038-CODE-008：同一份输入重试沿用同一个键（命中同一次创建，不建第二个任务）', () => {
  const ring = createKeyRing(counter())
  const first = ring.keyFor('send', parts())
  assert.equal(ring.keyFor('send', parts()), first)
  assert.equal(ring.keyFor('send', parts({ goal: '  修 README  ' })), first, '首尾空白不算改动')
})

test('F038-CODE-008：目标 / 档位 / 行为 / 所选模型组合任一变了就换键（否则同键异参永久 idempotency_conflict）', () => {
  const ring = createKeyRing(counter())
  const keys = new Set<string>()
  keys.add(ring.keyFor('send', parts()))
  keys.add(ring.keyFor('send', parts({ goal: '修 README 和 LICENSE' })))
  keys.add(ring.keyFor('send', parts({ goal: '修 README 和 LICENSE', tier: 'strict' })))
  keys.add(ring.keyFor('send', parts({ goal: '修 README 和 LICENSE', tier: 'strict', behavior: 'discuss' })))
  keys.add(ring.keyFor('send', parts({ goal: '修 README 和 LICENSE', tier: 'strict', behavior: 'discuss', comboRef: 'claude-code//sonnet' })))
  keys.add(ring.keyFor('send', parts({ goal: '修 README 和 LICENSE', tier: 'strict', behavior: 'discuss', comboRef: 'claude-code//sonnet', extra: 'a.md:12' })))
  assert.equal(keys.size, 6)
})

test('F038-CODE-008：发送与「仅创建」各带后缀、互不命中；键 path-safe', () => {
  const ring = createKeyRing(counter())
  const send = ring.keyFor('send', parts())
  const create = ring.keyFor('create', parts())
  assert.notEqual(send, create)
  assert.match(send, /-send$/u)
  assert.match(create, /-create$/u)
  assert.match(ring.keyFor('send', parts({ comboRef: undefined })), /^[A-Za-z0-9_-]+$/u)
})

// ---------------------------------------------------------------- F038-CODE-016 / 034 首派结果

const ok = { ok: true, task: { task_id: 'T1' }, room: { room_id: 'R1' } } as const
const tasks = [{ taskId: 'T1', roomId: 'R1' }, { taskId: 'T2', roomId: 'R2' }]

test('F038-CODE-016（承接 F033 FR-006「首派被拒、任务已建、可重试」）：被拒但 Core 回带 taskId → 切到已建任务的会话，带上拒绝原因', () => {
  const out = taskStartOutcomeOf({ ok: false, code: 'executor_unavailable', message: 'Codex 当前不可用', taskId: 'T2' }, tasks)
  assert.deepEqual(out, { kind: 'switch', roomId: 'R2', taskId: 'T2', notice: 'Codex 当前不可用' })
})

test('F038-CODE-034：被拒原因随切换带到任务面（notice 即 Core 的 message，不丢）', () => {
  const out = taskStartOutcomeOf({ ok: false, code: 'member_in_flight', message: '成员还在跑', taskId: 'T1' }, tasks)
  assert.equal(out.kind === 'switch' ? out.notice : undefined, '成员还在跑')
})

test('首派被拒但任务列表还没推送到：留在新建页并写明「任务已建」，不静默', () => {
  const out = taskStartOutcomeOf({ ok: false, code: 'executor_unavailable', message: 'Codex 当前不可用', taskId: 'T9' }, tasks)
  assert.equal(out.kind, 'stay')
  assert.match(out.kind === 'stay' ? out.error : '', /Codex 当前不可用.*任务已建/u)
})

test('F038-CODE-016（承接「幂等键冲突」）：同键异参 idempotency_conflict 留在新建页显示原因；任务没建成（无 taskId）同样留在新建页', () => {
  assert.deepEqual(taskStartOutcomeOf({ ok: false, code: 'idempotency_conflict', message: '这个新建请求已用于另一个目标' }, tasks), { kind: 'stay', error: '这个新建请求已用于另一个目标' })
  assert.deepEqual(taskStartOutcomeOf({ ok: false, code: 'unknown_target', message: '执行组合不存在' }, tasks), { kind: 'stay', error: '执行组合不存在' })
})

test('成功 → 进新任务的会话', () => {
  assert.deepEqual(taskStartOutcomeOf(ok, []), { kind: 'created', roomId: 'R1', taskId: 'T1' })
})

test('F038-CODE-008 / 034 接线：新建页经 createKeyRing 与 taskStartOutcomeOf 处置；工作台把 notice 落到提示行', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const pane = read('views/new-entry/new-entry-pane.tsx')
  assert.match(pane, /keyRing\.current\.keyFor\(action, \{ goal, tier: choice\.keyTier, behavior, comboRef, extra:/u)
  assert.match(pane, /taskStartOutcomeOf\(out, tasks\.status === 'ready' \? tasks\.value : \[\]\)/u)
  const wb = read('workbench.tsx')
  assert.match(wb, /setEntryNotice\(sel\.notice !== undefined && sel\.taskId !== undefined \? \{ taskId: sel\.taskId, text: sel\.notice \} : undefined\)/u)
  assert.match(wb, /const shownNotice = entryNoticeFor\(entryNotice, selected\?\.taskId\)/u)
  // 提示渲染在任务头部（所有 tab 都看得到），不是只在插件页分支里（navError 只在插件页显示）。
  assert.match(wb, /<\/nav>\s*\{shownNotice !== undefined && \(\s*<div role="alert" data-new-entry-notice=""/u)
})

test('F038-CODE-034：提示只属于被拒的那个任务——选中它显示，切走不显示，没有提示不显示', () => {
  const notice = { taskId: 'T2', text: 'Codex 当前不可用' }
  assert.equal(entryNoticeFor(notice, 'T2'), 'Codex 当前不可用')
  assert.equal(entryNoticeFor(notice, 'T1'), undefined)
  assert.equal(entryNoticeFor(notice, undefined), undefined)
  assert.equal(entryNoticeFor(undefined, 'T2'), undefined)
})

// ---------------------------------------------------------------- F038-CODE-006 卡片底部的下拉
// 模型组合下拉的行与触发键文字随 BUG-20261017004 改为两级选择，见 combo-picker-model.test.ts。

test('行为下拉：任务只有实现 / 讨论；会话可讨论 / 检视 / 实现；任务页的检视落到实现', () => {
  assert.deepEqual(behaviorOptionsOf({ kind: 'task' }).map(b => b.id), ['implement', 'discuss'])
  assert.deepEqual(behaviorOptionsOf({ kind: 'room' }).map(b => b.id), ['discuss', 'verify', 'implement'])
  assert.deepEqual(behaviorOptionsOf({ kind: 'task' }).map(b => b.label), ['实现', '讨论'])
  assert.equal(behaviorForContext({ kind: 'task' }, 'verify'), 'implement')
  assert.equal(behaviorForContext({ kind: 'room' }, 'verify'), 'verify')
})

test('F038-CODE-006 接线：卡片底部是 附加 · 审批档 · 行为 · 模型组合 · 发送（▾ 仅创建）；任务内审批档只读「随任务」', () => {
  const card = readFileSync(new URL('../src/client/views/new-entry/new-entry-card.tsx', import.meta.url), 'utf8')
  for (const anchor of ['data-new-entry-attach=""', 'attr="data-new-entry-tier"', 'attr="data-new-entry-behavior-menu"', 'attr="data-new-entry-combo-menu"', 'data-new-entry-send=""', 'attr="data-new-entry-more"', 'data-new-entry-create=""', 'data-new-entry-tier="follow"']) {
    assert.ok(card.includes(anchor), `卡片缺 ${anchor}`)
  }
  // 「仅创建」只在含 create 动作的上下文（任务）里出现，且收在发送旁的下拉里，不是独立按钮。
  assert.match(card, /p\.actions\.includes\('create'\) && \(\s*<ChipMenu (?:variant="ghost" )?attr="data-new-entry-more"/u)
  assert.doesNotMatch(card, /<Button[^>]*data-new-entry-create/u)
  // 模型组合是下拉（不再是单选列表）。
  assert.doesNotMatch(card, /type="radio"/u)
})

// ---------------------------------------------------------------- F013 T017 默认审批档（FR-004 / UX-006 / DOC-010）

test('F013：审批档——用户动过以所选为准；读回默认档后显示它；读回之前或读失败显示「默认」；没动过时发送一律不带档（F013-CODE-003）', () => {
  assert.deepEqual(tierChoiceOf(undefined, { status: 'loading' }), { shown: 'default', send: undefined, keyTier: 'default' })
  assert.deepEqual(tierChoiceOf(undefined, { status: 'error' }), { shown: 'default', send: undefined, keyTier: 'default' })
  assert.deepEqual(tierChoiceOf(undefined, { status: 'ready', tier: 'strict' }), { shown: 'strict', send: undefined, keyTier: 'default' }, '读回只改显示，发送仍不带档')
  assert.deepEqual(tierChoiceOf('auto', { status: 'loading' }), { shown: 'auto', send: 'auto', keyTier: 'auto' })
  assert.deepEqual(tierChoiceOf('auto', { status: 'ready', tier: 'strict' }), { shown: 'auto', send: 'auto', keyTier: 'auto' }, '读回晚于用户选择：不覆盖')
  assert.equal(TIER_DEFAULT_LABEL, '默认')
})

test('F013-CODE-003 读回默认档前后、同一意图（没动过档位）：同一个幂等键、同样不带档——首次发送客户端失败而服务端已建成时，读回之后重试命中原任务', () => {
  let n = 0
  const ring = createKeyRing(() => `k${String(++n)}`)
  const parts = (tier: string): KeyParts => ({ goal: '缓存层', tier, behavior: 'implement', comboRef: 'c1' })
  const before = tierChoiceOf(undefined, { status: 'loading' })
  const after = tierChoiceOf(undefined, { status: 'ready', tier: 'strict' })
  assert.equal(ring.keyFor('create', parts(before.keyTier)), ring.keyFor('create', parts(after.keyTier)), '读回不换键')
  assert.deepEqual([before.send, after.send], [undefined, undefined], '重试不改带显式档（否则其间默认档改过会报「审批档不同」）')
  assert.notEqual(ring.keyFor('create', parts(tierChoiceOf('auto', { status: 'ready', tier: 'strict' }).keyTier)), ring.keyFor('create', parts(after.keyTier)), '用户改了档位才换键')
})

test('F013 接线：新建页经 coreFacts 取初始档、发送用 tierChoiceOf 的 send（读回前不带档）；卡片给「默认」显示文案', () => {
  const pane = readFileSync(new URL('../src/client/views/new-entry/new-entry-pane.tsx', import.meta.url), 'utf8')
  assert.ok(pane.includes('tier: choice.keyTier'), 'F013-CODE-003：幂等键用意图，不用显示值')
  assert.match(pane, /api\.coreFacts\(\)/u)
  assert.match(pane, /tierChoiceOf\(pickedTier, facts\)/u)
  for (const call of ['api.createTask(goal.trim(), key, choice.send, projectId)', '...(choice.send === undefined ? {} : { approvalTier: choice.send })']) assert.ok(pane.includes(call), call)
  assert.doesNotMatch(pane, /DEFAULT_TIER/u, '不再在前端写死初始档')
  const card = readFileSync(new URL('../src/client/views/new-entry/new-entry-card.tsx', import.meta.url), 'utf8')
  assert.match(card, /TIER_DEFAULT_LABEL/u)
  const api = readFileSync(new URL('../src/client/data/api.ts', import.meta.url), 'utf8')
  assert.match(api, /coreFacts: \(\) => read\('orkestProjection', 'coreFacts', \{\}\)/u)
})
