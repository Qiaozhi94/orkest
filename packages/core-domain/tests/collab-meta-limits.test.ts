/**
 * BUG-20261023001 —— 协作元信息的执行组合带已知能力限制（OpenCode 2.x：用户 MCP 不可用；不能运行中追加），做推荐的成员据此避开。
 * 只在有限制时写（按固定顺序、去重）：没有限制的局面快照内容与 id 不变；正文写成中性的一句。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleCollabMeta, collabMetaSnapshotOf, renderCollabMeta } from '../src/index.ts'
import type { CollabMetaFacts } from '../src/index.ts'

const combo = { comboRef: 'opencode/default/m/high', label: 'OpenCode m', rateLimits: false, inFlight: false }
const facts = (extra: Partial<CollabMetaFacts['combos'][number]> = {}): CollabMetaFacts => ({ combos: [{ ...combo, ...extra }], round: 0, members: [] })

test('BUG-20261023001：有限制 → 组合项带 limits（固定顺序、去重），正文写明', () => {
  const meta = assembleCollabMeta(facts({ limits: ['no_steer', 'no_user_mcp', 'no_steer'] }))
  assert.deepEqual(meta.combos[0]?.limits, ['no_user_mcp', 'no_steer'])
  const text = renderCollabMeta(meta, { handoffAvailable: false })
  assert.match(text, /- opencode\/default\/m\/high（OpenCode m）限制：用不了用户自己配的 MCP（联网检索、查文档等工具不可用）、运行中不能追加消息；档次/u)
})

test('BUG-20261023001：没有限制（缺省或空）→ 快照不带 limits、id 与旧局面相同；正文不出现「限制」', () => {
  const before = collabMetaSnapshotOf(assembleCollabMeta(facts()))
  const empty = collabMetaSnapshotOf(assembleCollabMeta(facts({ limits: [] })))
  assert.equal(Object.hasOwn(empty.content.combos[0] ?? {}, 'limits'), false)
  assert.equal(empty.id, before.id)
  assert.notEqual(collabMetaSnapshotOf(assembleCollabMeta(facts({ limits: ['no_user_mcp'] }))).id, before.id, '有限制即另一局面')
  assert.doesNotMatch(renderCollabMeta(before.content, { handoffAvailable: false }), /限制：/u)
})
