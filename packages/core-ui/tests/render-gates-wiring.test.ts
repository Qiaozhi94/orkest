/**
 * F016-CODE-064 — 渲染层守卫的接线锁（node 测试不加载 JSX，同 workbench-wiring 的做法）：判定已收进有单测的模型函数，
 * 这里锁住组件确实经由它们判定——改回内联判定（或范围面板改回只认 collab_meta）即红。点按路径另由 e2e
 * `evidence-acceptance.spec.ts` 覆盖（「归入」须选、范围面板里随派工的 Finding 不可取消勾选）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')

test('composer：须选归入经 instancePickOf（Core send 同一判定），发送闸只经 sendBlockOf、关联字段只经 linkExtrasOf，不内联', () => {
  const src = read('views/composer.tsx')
  assert.match(src, /const instancePick = recommendationId === undefined \? instancePickOf\(view, effectiveMode, recipients\) :/u, '用实际派工行为判断归入，包括未选行为时显式 @ 检视成员')
  assert.match(src, /const block = sendBlockOf\(\{ draftMissing, instanceRequired: instancePick\.required,[^\n]*pickedInstance, verifyReady: verifying\.ready \}\)\n\s*if \(block !== undefined\) \{ setNotice\(block\); return \}/u,
    '发送闸只经 sendBlockOf，命中即提示并不发送')
  assert.match(src, /\.\.\.linkExtrasOf\(\{ pickedInstance, recommendationId, briefDroppedFor \}\)/u)
  for (const inline of [/combo_instance_required/u, /missing_source/u, /verify_subject_pending/u, /jointDirectPickOf/u, /comboInstances/u, /dropFindingBrief:/u, /comboInstanceId:/u]) {
    assert.doesNotMatch(src, inline, `composer 不得内联判定：${String(inline)}`)
  }
})

test('dispatch-panel：范围面板的「不可取消勾选」只经 isFixedScopeRole（含随派工的 Finding），不按角色名内联', () => {
  const src = read('views/dispatch-panel.tsx')
  assert.match(src, /disabled=\{isFixedScopeRole\(g\.role\)\}/u)
  assert.doesNotMatch(src, /role === 'collab_meta'|role !== 'collab_meta'/u, '改回只认 collab_meta 时随派工的 Finding 可在范围里被去掉（F016-CODE-018）')
  assert.doesNotMatch(src, /'finding_brief'/u)
})
