/**
 * F004 T014：覆盖路径（spec FR-003 / UX-002、AC-004；design §3 context_policy）。
 *
 * 收窄 / 扩大 / 两者都记 overridden 与方向，提交时落盘、交付后不变；只有扩大让验证降为 degraded；改模式只记 mode_source。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, CODEX, ZCODE, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, promptOf } from './support/mode-harness.ts'

test('收窄 / 扩大 / 两者：overridden 与方向在提交时落盘，交付后不变', async () => {
  const h = await dispatchHarness()
  try {
    await answered(h, 'm-1', 'implement', '写好了。')
    const cases = [
      ['m-n', CLAUDE.comboRef, { removed: [{ kind: 'task' as const, id: h.task.task_id }] }, 'narrowed'],
      ['m-e', ZCODE.comboRef, { expanded: true }, 'expanded'],
      ['m-b', CODEX.comboRef, { removed: [{ kind: 'task' as const, id: h.task.task_id }], expanded: true }, 'both'],
    ] as const
    for (const [id, combo, override, direction] of cases) {
      const d = await delivered(h, id, 'verify', [combo], { override })
      assert.deepEqual([d.state, d.context_policy?.overridden, d.context_policy?.direction], ['submitted', true, direction], id)
    }
  } finally { await h.f.close() }
})

test('验证：只有扩大降为 degraded；只收窄仍是 independent / correlated', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const expanded = await delivered(h, 'm-e', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id, override: { expanded: true } })
    assert.deepEqual([expanded.independence?.verdict, expanded.independence?.expanded], ['degraded', true])
    const narrowed = await delivered(h, 'm-n', 'verify', [ZCODE.comboRef], { subjectDispatchId: impl.dispatch_id, override: { removed: [{ kind: 'task', id: h.task.task_id }] } })
    assert.deepEqual([narrowed.independence?.verdict, narrowed.context_policy?.direction], ['independent', 'narrowed'])
    const narrowedSame = await delivered(h, 'm-s', 'verify', [CODEX.comboRef], { subjectDispatchId: impl.dispatch_id, override: { removed: [{ kind: 'task', id: h.task.task_id }] } })
    assert.equal(narrowedSame.independence?.verdict, 'correlated')
  } finally { await h.f.close() }
})

test('扩大的验证确实看到了整个 Room：实现过程的消息与其它回答进了下发内容（degraded 名副其实）', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const plain = await delivered(h, 'm-p', 'verify', [ZCODE.comboRef], { subjectDispatchId: impl.dispatch_id })
    assert.equal(promptOf(h, plain.dispatch_id).includes('@成员 m-1'), false)
    const expanded = await delivered(h, 'm-e', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id, override: { expanded: true } })
    assert.ok(promptOf(h, expanded.dispatch_id).includes('@成员 m-1'), '实现的触发消息')
  } finally { await h.f.close() }
})

test('改模式不是覆盖：显式选模式只记 mode_source = user，overridden = false', async () => {
  const h = await dispatchHarness()
  try {
    for (const [id, mode] of [['m-1', 'discuss'], ['m-2', 'research']] as const) {
      const d = await delivered(h, id, mode, [CLAUDE.comboRef])
      assert.deepEqual([d.mode_source, d.context_policy?.overridden, d.context_policy?.direction], ['user', false, undefined], mode)
    }
  } finally { await h.f.close() }
})
