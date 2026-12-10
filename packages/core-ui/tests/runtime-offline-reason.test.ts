/**
 * F048 T902 [TEST]（`AC-002`；兼测 `FR-002`、§3 边界场景「状态未知」「执行器明确不提供额度」）—— 离线原因只出现一次。
 * 验收轨，只依据 spec FR-002 / §3 与 design §1（影响面表）、§2（`adapterQuotaOf` 四态、`comboTagOf`）、§6（概览状态格原因行），
 * 不读实现轨的产品改动。
 *
 * 被测接口（实现轨照此实现）：
 * - `adapterQuotaOf(e)` 保留原名、扩展语义：离线 → `{ state: 'unknown', text: '—', title: '离线：<publicReason(reason)>' }`；
 *   `rateLimitsUnavailable` 有值且没有窗口 → 原样那句话（F047 FR-008）；状态未知 / 在线 → 同 `quotaOf`；
 * - `adapterRowsOf` 的额度格与组合行（`executorComboRow`）的额度改用它；
 * - `comboTagOf(row)`（`runtime-model.ts` 导出；行数超限时放进 `combo-groups.ts`——两处都认）：仅协调「仅协调」；不可派工且原因以
 *   「执行器离线：」开头 → `text`「不可派工 · 执行器离线」、`title` 原因全文；其它不可派工「不可派工 · <原因>」（现状）；否则没有；
 * - 概览状态格：`Status` 的可选 `reasonLine`（只用于离线；状态未知文字不拆，`statusOf` 不改）。
 *
 * 守着不变的：共享的 `quotaOf` 离线仍写「离线 · 原因」（输入框额度位、推荐卡、组合菜单靠它示警，F047-CODE-014）。
 *
 * 红灯期（2026-11-24）新用例挂 `todo`；转绿时由实现轨把 `TODO` 改成 `{}`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { tabsOf } from '@qiaozhi/orkest-core-domain'
import type { RuntimeCombo, RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { publicReason, quotaOf } from '../src/client/copy.ts'
import { adapterQuotaOf, adapterRowsOf, comboRowsOf, comboRowsOfExecutor } from '../src/client/views/runtime/runtime-model.ts'
import type { ComboRow } from '../src/client/views/runtime/runtime-model.ts'

const TODO = {}

type TagOf = (row: ComboRow) => { readonly text: string; readonly title?: string } | undefined

/** `comboTagOf` 在 `runtime-model.ts` 或 `combo-groups.ts`（design §1：行数超限时挪过去）。 */
async function loadTag(): Promise<TagOf> {
  const model = await import('../src/client/views/runtime/runtime-model.ts') as unknown as Record<string, unknown>
  if (typeof model.comboTagOf === 'function') return model.comboTagOf as TagOf
  let groups: Record<string, unknown> | undefined
  try { groups = await import(new URL('../src/client/views/runtime/combo-groups.ts', import.meta.url).href) as Record<string, unknown> } catch { groups = undefined }
  if (typeof groups?.comboTagOf === 'function') return groups.comboTagOf as TagOf
  return assert.fail('comboTagOf 尚未提供（T003：runtime-model.ts 或 combo-groups.ts 导出）')
}

const NOW = new Date(2026, 10, 24, 9, 0, 0).getTime()

/** 200 字以上、带内部编号（`publicReason` 会滤掉）的缺二进制原因（spec FR-002 场景）。 */
const LONG = `missing_binary：在 PATH 上找不到 zcode-app-cli（F008 实测），也没有在插件配置里写 CLI 路径；${'请安装 zcode 命令行工具后在终端确认 zcode-app-cli --version 能输出版本号，再回到这里点重新检查；'.repeat(4)}`
const PUBLIC = publicReason(LONG)

const exec = (executorId: string, extra: Partial<RuntimeExecutorView> = {}): RuntimeExecutorView => ({
  executorId, displayName: executorId, online: true, capabilities: {}, capabilityReasons: {}, protocolFamily: 'acp', observedAt: 1, capabilityTable: [], combos: [], inflight: [], ...extra,
})
const combo = (ref: string, extra: Partial<RuntimeCombo> = {}): RuntimeCombo => ({ comboRef: ref, label: ref, availability: 'available', rateLimits: false, ...extra })
const view = (executors: readonly RuntimeExecutorView[]): RuntimeView => ({
  machine: { hostname: 'lab', kind: 'local', state: 'online', processCount: 0, recycledCount: 0, snapshotStore: { root: '/r' } },
  native: { available: true, routes: [{ comboRef: 'dsh-native/deepseek/chat', label: 'deepseek · chat' }], unlisted: [] }, executors, probing: false, observedAt: 1,
})

const offlineZcode = (): RuntimeExecutorView => exec('zcode', {
  online: false, reason: LONG, version: '3.14.5',
  // 离线前目录已验证：Core 照列组合，原因以「执行器离线：」开头（core-service combo-facts）。
  combos: ['low', 'high'].map(effort => combo(`zcode//glm-4.6/${effort}`, { label: `zcode · glm-4.6 · ${effort}`, model: 'glm-4.6', effort, availability: 'unavailable', reason: `执行器离线：${LONG}` })),
})

test('前提：长原因 200 字以上，且 publicReason 会滤掉内部编号', () => {
  assert.ok(LONG.length >= 200, String(LONG.length))
  assert.doesNotMatch(PUBLIC, /F008/u)
})

// ---------------------------------------------------------------- adapterQuotaOf 四态

test('AC-002 / FR-002：adapterQuotaOf 离线（非 agy）写「—」，悬停「离线：<原因>」（原因经 publicReason）', TODO, () => {
  assert.deepEqual(adapterQuotaOf(offlineZcode(), NOW), { state: 'unknown', text: '—', title: `离线：${PUBLIC}` })
  assert.deepEqual(adapterQuotaOf(exec('codex', { online: false, reason: 'not_signed_in：codex 未登录', rateLimits: [{ label: '5h', usedPercent: 10 }] }), NOW), { state: 'unknown', text: '—', title: '离线：not_signed_in：codex 未登录' }, '离线时有旧窗口也不写额度')
})

test('AC-002：adapterQuotaOf 在线 / 状态未知同 quotaOf；执行器不提供额度（agy）在线离线都写那句话', TODO, () => {
  const online = exec('codex', { rateLimits: [{ label: '5h', usedPercent: 12, resetsAt: NOW + 3_600_000 }] })
  assert.deepEqual(adapterQuotaOf(online, NOW), quotaOf(online, NOW))
  const unknown = exec('codex', { online: false, stateUnknown: true, reason: `状态未知：${LONG}` })
  assert.deepEqual(adapterQuotaOf(unknown, NOW), quotaOf(unknown, NOW))
  assert.equal(adapterQuotaOf(unknown, NOW).text, '状态未知', '状态未知不当离线（F033-CODE-019）')
  for (const online of [true, false]) {
    const agy = exec('agy', { online, rateLimitsUnavailable: 'agy 不提供额度', ...(online ? {} : { reason: LONG }) })
    assert.deepEqual(adapterQuotaOf(agy, NOW), { state: 'unavailable', text: 'agy 不提供额度', title: 'agy 不提供额度' }, `agy ${online ? '在线' : '离线'}`)
  }
})

test('F047-CODE-014：共享的 quotaOf 离线仍写「离线 · 原因」（输入框额度位、推荐卡、组合菜单），不随本 Feature 改', TODO, () => {
  const q = quotaOf(offlineZcode(), NOW)
  assert.equal(q.state, 'offline')
  assert.equal(q.text, `离线 · ${PUBLIC}`)
})

// ---------------------------------------------------------------- 概览适配器表与组合表

test('AC-002：概览适配器表——离线执行器的额度格「—」、悬停含原因；状态仍是「离线」+ 原因（原因只给状态格）', TODO, () => {
  const v = view([exec('codex', { rateLimits: [{ label: '5h', usedPercent: 12 }] }), offlineZcode()])
  const rows = adapterRowsOf(v, tabsOf(v.executors, undefined), NOW)
  const z = rows.find(r => r.key === 'zcode')
  assert.ok(z !== undefined)
  assert.deepEqual(z.quota, { state: 'unknown', text: '—', title: `离线：${PUBLIC}` })
  assert.deepEqual(z.status, { kind: 'offline', text: '离线', why: PUBLIC }, 'statusOf 不改：首行「离线」，原因在 why（概览渲染成原因行）')
  assert.equal(z.version, '3.14.5')
  assert.deepEqual(rows.find(r => r.key === 'codex')?.quota, quotaOf(v.executors[0], NOW), '在线执行器的额度格不变')
})

test('§3 边界：状态未知的长原因——状态文字照旧「状态未知：<原因>」（不拆原因行）、额度格「状态未知」', TODO, () => {
  const v = view([exec('opencode', { online: false, stateUnknown: true, reason: `状态未知：${LONG}` })])
  const row = adapterRowsOf(v, tabsOf(v.executors, undefined), NOW).find(r => r.key === 'opencode')
  assert.ok(row !== undefined)
  assert.equal(row.status.kind, 'unknown')
  assert.equal(row.status.text, `状态未知：${PUBLIC}`, 'statusOf 给的文字原样（单行省略只是样式）')
  assert.equal(row.quota?.text, '状态未知')
})

test('AC-002：执行组合表——执行器离线而不可派工的组合额度格「—」、悬停含原因；agy 离线的组合仍写「agy 不提供额度」', TODO, () => {
  const rows = comboRowsOf(view([offlineZcode()]), NOW).filter(r => r.comboRef.startsWith('zcode/'))
  assert.equal(rows.length, 2, '离线前验证过的组合照列')
  for (const r of rows) {
    assert.equal(r.dispatchable, false)
    assert.equal(r.quota?.text, '—', `${r.label} 的额度格`)
    assert.equal(r.quota?.title, `离线：${PUBLIC}`)
  }
  const agy = comboRowsOfExecutor(exec('agy', { online: false, reason: LONG, rateLimitsUnavailable: 'agy 不提供额度', combos: [combo('agy//gpt-oss-120b/', { availability: 'unavailable', reason: `执行器离线：${LONG}` })] }), NOW)
  assert.equal(agy[0]?.quota?.text, 'agy 不提供额度', 'F047 FR-008：离线也写那句话')
})

// ---------------------------------------------------------------- 组合胶囊

test('AC-002 / FR-002：comboTagOf——执行器离线的不可派工只写「不可派工 · 执行器离线」、原因全文放悬停；其它不可派工照旧带原因；仅协调；可派工没有', TODO, async () => {
  const tagOf = await loadTag()
  const [offRow] = comboRowsOfExecutor(offlineZcode(), NOW)
  assert.ok(offRow !== undefined)
  assert.ok(offRow.reason?.startsWith('执行器离线：'), '前提：组合原因以「执行器离线：」开头')
  const off = tagOf(offRow)
  assert.equal(off?.text, '不可派工 · 执行器离线')
  assert.equal(off?.title, offRow.reason, '原因全文在悬停里')
  assert.doesNotMatch(off?.text ?? '', /missing_binary/u, '胶囊不带原因全文')

  const [other] = comboRowsOfExecutor(exec('codex', { combos: [combo('codex//m/high', { availability: 'unavailable', reason: '目录里没有该深度' })] }), NOW)
  assert.ok(other !== undefined)
  assert.equal(tagOf(other)?.text, '不可派工 · 目录里没有该深度', '现状')
  assert.equal(tagOf({ ...other, reason: undefined })?.text, '不可派工', '没有原因时只写「不可派工」（现状）')

  const native = comboRowsOf(view([]), NOW).find(r => r.coordinatorOnly)
  assert.ok(native !== undefined)
  assert.equal(tagOf(native)?.text, '仅协调')

  const [ok] = comboRowsOfExecutor(exec('codex', { combos: [combo('codex//m/low')] }), NOW)
  assert.ok(ok !== undefined)
  assert.equal(tagOf(ok), undefined)
})

// ---------------------------------------------------------------- 视图接线（源码结构；core-ui 单测不渲染 React）

const dir = new URL('../src/client/views/runtime/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')

test('接线：概览状态格给 Status 传 reasonLine（原因另起一行）；组合胶囊经 comboTagOf；adapter 页按账号显示额度', TODO, () => {
  assert.match(read('runtime-parts.tsx'), /export function Status\(\{[^)]*\breasonLine\b/u, 'Status 接受可选 reasonLine（design §1）')
  assert.match(read('overview.tsx'), /<Status\b[^>]*\breasonLine\b/u, '概览适配器表的状态格开 reasonLine')
  assert.doesNotMatch(read('adapter-page.tsx'), /<Status\b[^>]*\breasonLine\b/u, 'adapter 页状态行照旧（原因在 data-runtime-offline-why）')
  assert.match(read('combo-table.tsx'), /\bcomboTagOf\(/u, '组合胶囊文字取自纯模型（视图不自行推导口径，NFR-001）')
  const quotaLine = read('adapter-page.tsx').split('\n').find(l => l.includes('label="额度"'))
  assert.match(quotaLine ?? '', /<AccountQuota\b/u)
})

test('F048-CODE-003：「执行器离线：」前缀与 Core 两处产生点同源——core-service #verdictOf 与 core-domain combo-standing 都以它开头写原因', async () => {
  const { OFFLINE_REASON_PREFIX } = await import('../src/client/views/runtime/combo-groups.ts')
  const { readFileSync } = await import('node:fs')
  for (const rel of ['../../core-service/src/combo-facts-catalog.ts', '../../core-domain/src/combo-standing.ts']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.ok(src.includes(`reason: \`${OFFLINE_REASON_PREFIX}\${`), `${rel} 不再以「${OFFLINE_REASON_PREFIX}」写离线原因：comboTagOf 识别不出，原因会在概览里出现两次（FR-002）`)
  }
})

