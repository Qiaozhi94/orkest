/**
 * F015 T015：Room 派工结果下方的产出行（spec FR-008 / UX-004；design §6；AC-010）。
 * - 按派工列出 OutputRef：标题 + kind + revision（取自 target_ref 的 @<rev>）；
 * - 点击「打开」= 切到资源 tab 并带 focus（output）；
 * - 能力不可用时产出行仍在，「打开」给出「能力当前不可用」说明而不是跳转。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { outputRowsOf } from '../src/client/views/output-row-model.ts'

const out = (id: string, dispatch: string, ref: string, title: string) => ({ id, task_id: 't', dispatch_id: dispatch, kind: 'artifact', target_ref: ref, title, owner_capability: 'artifact', created_at: '2026-10-09T10:00:00.000Z' })
const view = { outputs: [out('o1', 'D1', 'artifact:art_a@2', 'plan.md'), out('o2', 'D2', 'artifact:art_b@1', 'b.ts'), out('o3', 'D1', 'artifact:art_c@10', 'report.html')] } as never

test('按派工列出：标题、kind、revision；其它派工的不混入', () => {
  const rows = outputRowsOf(view, 'D1', 'available')
  assert.deepEqual(rows.map(r => [r.title, r.kind, r.rev]), [['plan.md', 'artifact', 2], ['report.html', 'artifact', 10]])
  assert.deepEqual(rows[0]?.open, { kind: 'focus', focus: { kind: 'output', outputRefId: 'o1' } })
})

test('能力不可用（absent / failed / blocked / incompatible）：行仍在，打开给出说明', () => {
  for (const state of ['absent', 'failed', 'blocked', 'incompatible'] as const) {
    const rows = outputRowsOf(view, 'D1', state)
    assert.equal(rows.length, 2)
    assert.deepEqual(rows[0]?.open, { kind: 'unavailable', text: '能力当前不可用' })
  }
  assert.equal(outputRowsOf(view, 'D1', 'degraded')[0]?.open.kind, 'focus', '降级仍可打开')
})

test('没有产出或旧视图（没有 outputs 字段）：空列表', () => {
  assert.deepEqual(outputRowsOf({} as never, 'D1', 'available'), [])
})
