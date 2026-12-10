/**
 * F052 T034（`FR-011`, `AC-008`；design §4「严格档拒绝点」第 1 条）—— 执行器不支持的审批档：判定、文案与组合可选性。
 * 只按执行器描述的 `unsupported_tiers` / `unsupported_tier_reasons` 判（不写死执行器 id）；原因由执行器给，没给用通用文案。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { TierGatedCombo } from '../src/index.ts'
import { TIER_UNSUPPORTED_FALLBACK, tierSupportOf, tierUnsupportedMessageOf, tierUnsupportedNoteOf, tierUnsupportedReasonOf, withTierAvailability } from '../src/index.ts'

const NATIVE = { unsupported_tiers: ['strict'] as const, unsupported_tier_reasons: { strict: '严格档依赖的 hook 插件已被 dsh 挪进 experimental' } }

test('描述 → 档位支持事实：没写字段即三档都支持（不推断）；写了照抄', () => {
  assert.deepEqual(tierSupportOf(undefined), {})
  assert.deepEqual(tierSupportOf({}), {})
  assert.deepEqual(tierSupportOf({ unsupported_tiers: [] }), {})
  assert.deepEqual(tierSupportOf(NATIVE), { unsupportedTiers: ['strict'], unsupportedTierReasons: { strict: '严格档依赖的 hook 插件已被 dsh 挪进 experimental' } })
})

test('判定：只有在 unsupported_tiers 里的档不受支持；原因取执行器给的，没给（或空白）用通用文案', () => {
  const support = tierSupportOf(NATIVE)
  assert.equal(tierUnsupportedReasonOf(support, 'strict'), '严格档依赖的 hook 插件已被 dsh 挪进 experimental')
  assert.equal(tierUnsupportedReasonOf(support, 'standard'), undefined)
  assert.equal(tierUnsupportedReasonOf(support, 'auto'), undefined)
  assert.equal(tierUnsupportedReasonOf(undefined, 'strict'), undefined)
  assert.equal(tierUnsupportedReasonOf({ unsupportedTiers: ['auto'] }, 'auto'), TIER_UNSUPPORTED_FALLBACK)
  assert.equal(tierUnsupportedReasonOf({ unsupportedTiers: ['auto'], unsupportedTierReasons: { auto: '  ' } }, 'auto'), TIER_UNSUPPORTED_FALLBACK)
})

test('文案：拒绝写执行器名与档名，置灰副行写档名（组标题已有执行器名）', () => {
  assert.equal(tierUnsupportedMessageOf('dsh', 'strict', '严格档依赖的 hook 插件已被 dsh 挪进 experimental'), 'dsh不支持严格档：严格档依赖的 hook 插件已被 dsh 挪进 experimental')
  assert.equal(tierUnsupportedNoteOf('strict', 'x'), '严格档不可用：x')
})

test('组合可选性：作用域档位不受支持的组合判为不可用并带原因；受支持的与原本就不可用的原样', () => {
  const combos: (TierGatedCombo & { comboRef: string })[] = [
    { comboRef: 'a', available: true, availability: 'available' as const, ...tierSupportOf(NATIVE) },
    { comboRef: 'b', available: true },
    { comboRef: 'c', available: false, availability: 'unavailable' as const, reason: '执行器离线：x', ...tierSupportOf(NATIVE) },
    { comboRef: 'd', available: true, availability: 'unknown' as const, reason: '目录未刷新', ...tierSupportOf(NATIVE) },
  ]
  const strict = withTierAvailability(combos, 'strict')
  assert.deepEqual(strict.map(c => [c.comboRef, c.availability, c.available, c.reason]), [
    ['a', 'unavailable', false, '严格档不可用：严格档依赖的 hook 插件已被 dsh 挪进 experimental'],
    ['b', undefined, true, undefined],
    ['c', 'unavailable', false, '执行器离线：x'],
    ['d', 'unavailable', false, '严格档不可用：严格档依赖的 hook 插件已被 dsh 挪进 experimental'],
  ])
  assert.deepEqual(withTierAvailability(combos, 'standard'), combos, '标准档下全部原样')
})
