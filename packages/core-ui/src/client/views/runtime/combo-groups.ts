/**
 * F048 FR-003 / FR-004：执行组合表按「执行器 + 配置 + 模型」折叠的纯模型，与组合胶囊文字（FR-002）。
 * 口径只在这里定义一次，`combo-table.tsx` 只渲染；`ComboRow` 不改，分组键与组标签由 `comboRef` 与行标签现算（design §2）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/combo-groups
 */
import { COMBO_LABEL_SEPARATOR, parseComboRef } from '@qiaozhi/orkest-contracts'

import type { QuotaView } from '../../copy.ts'
import type { ComboRow } from './runtime-basics.ts'

/** 模型行列出的深度标签上限：超过时列前 `EFFORT_TAG_LIMIT - 1` 个 +「+n」（design §6）。 */
export const EFFORT_TAG_LIMIT = 6

/** 组合（与模型行）的状态胶囊。 */
export interface ComboTag {
  readonly kind: 'coordinator' | 'blocked' | 'some-blocked'
  readonly text: string
  readonly title?: string
}

/** 组的额度：各行额度文字相同取第一行的；不同时为 `mixed`（渲染「见展开」，有深度打满时带「不足」态）。 */
export type GroupQuota = QuotaView | { readonly mixed: true; readonly exhausted: boolean; readonly title: string }

export interface ComboGroup {
  readonly key: string
  readonly label: string
  /** 组内组合，保持输入顺序（≥ 1）。 */
  readonly rows: readonly ComboRow[]
  readonly efforts: readonly string[]
  /** 组内可派工的组合数（FR-004，模型行的界面属性）。 */
  readonly dispatchable: number
  readonly tierText: string
  readonly tierTitle?: string
  readonly quota?: GroupQuota
  readonly tag?: ComboTag
}

/**
 * 模型行显示的深度标签（design §6）：不超过上限时全列；超过时列前 `EFFORT_TAG_LIMIT - 1` 个 +「+n」，`title` 列全部。
 * @param efforts - 组内各深度（组内行序）。
 */
export function effortTagsOf(efforts: readonly string[]): { readonly shown: readonly string[]; readonly title?: string } {
  if (efforts.length <= EFFORT_TAG_LIMIT) return { shown: efforts }
  return { shown: [...efforts.slice(0, EFFORT_TAG_LIMIT - 1), `+${String(efforts.length - EFFORT_TAG_LIMIT + 1)}`], title: efforts.join(' · ') }
}

/**
 * Core 给「执行器离线而不可派工」的组合写的原因前缀（core-service `combo-facts.ts` 的 `#verdictOf`、core-domain `combo-standing.ts`）。
 * 两边措辞一变，FR-002 就退回（原因在概览又出现两次）——由 `runtime-offline-reason.test.ts` 的结构断言守（F048-CODE-003）。
 */
export const OFFLINE_REASON_PREFIX = '执行器离线：'

/**
 * 组合行的状态胶囊（FR-002）：仅协调；因执行器离线而不可派工的只写「不可派工 · 执行器离线」、原因全文进悬停（原因只在状态处出现一次）；
 * 其它不可派工写原因（现状）。
 * @param row - 组合行。
 */
export function comboTagOf(row: ComboRow): ComboTag | undefined {
  if (row.coordinatorOnly) return { kind: 'coordinator', text: '仅协调', title: '只作协调载体、不接成员派工' }
  if (row.dispatchable) return undefined
  if (row.reason?.startsWith(OFFLINE_REASON_PREFIX) === true) return { kind: 'blocked', text: '不可派工 · 执行器离线', title: row.reason }
  return { kind: 'blocked', text: `不可派工${row.reason === undefined ? '' : ` · ${row.reason}`}`, ...(row.reason === undefined ? {} : { title: row.reason }) }
}

/** 分组键：执行器 + 配置 + 模型（三段带分隔防撞）；不是四段 ref 时用 ref 本身，即自成一组。 */
function groupKeyOf(ref: string): string {
  const parsed = parseComboRef(ref)
  return parsed === undefined ? ref : JSON.stringify([parsed.executorId, parsed.configId ?? '', parsed.model])
}

/** 组标签：行标签去掉末尾「<分隔符><深度>」；ref 没有深度段或标签不以它结尾时等于行标签。 */
function groupLabelOf(row: ComboRow): string {
  const effort = parseComboRef(row.comboRef)?.effort
  if (effort === undefined) return row.label
  const tail = `${COMBO_LABEL_SEPARATOR}${effort}`
  return row.label.endsWith(tail) ? row.label.slice(0, -tail.length) : row.label
}

function groupQuotaOf(rows: readonly ComboRow[]): GroupQuota | undefined {
  const first = rows[0]?.quota
  if (rows.every(r => r.quota?.text === first?.text)) return first
  const full = rows.filter(r => r.quota?.state === 'readable' && r.quota.exhausted)
  return { mixed: true, exhausted: full.length > 0, title: full.length > 0 ? `额度已满：${full.map(r => r.effort).join('、')}` : '各深度的额度不同，展开看' }
}

function groupTagOf(rows: readonly ComboRow[]): ComboTag | undefined {
  if (rows.every(r => r.coordinatorOnly)) return comboTagOf(rows[0] as ComboRow)
  const blocked = rows.filter(r => !r.dispatchable && !r.coordinatorOnly)
  if (blocked.length === 0) return undefined
  const texts = new Set(blocked.map(r => comboTagOf(r)?.text))
  if (blocked.length === rows.length && texts.size === 1) return comboTagOf(blocked[0] as ComboRow)
  return { kind: 'some-blocked', text: `${String(blocked.length)} 个不可派工`, title: blocked.map(r => `${r.effort}：${r.reason ?? '不可派工'}`).join('\n') }
}

/**
 * 按「执行器 + 配置 + 模型」分组（FR-003）：对每一行只访问一次，组按首次出现的顺序排、组内保持输入顺序——
 * 输入已是现有顺序（概览：可派工 → 不可派工 → 仅协调；adapter 页：目录原序）。
 * @param rows - 组合行（现有顺序）。
 */
export function comboGroupsOf(rows: readonly ComboRow[]): readonly ComboGroup[] {
  const buckets = new Map<string, { label: string; rows: ComboRow[] }>()
  for (const row of rows) {
    const key = groupKeyOf(row.comboRef)
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, { label: groupLabelOf(row), rows: [row] })
    else bucket.rows.push(row)
  }
  return [...buckets].map(([key, b]): ComboGroup => {
    const tiers = new Set(b.rows.map(r => r.tierText))
    const quota = groupQuotaOf(b.rows)
    const tag = groupTagOf(b.rows)
    return {
      key, label: b.label, rows: b.rows, efforts: b.rows.map(r => r.effort), dispatchable: b.rows.filter(r => r.dispatchable).length,
      tierText: tiers.size === 1 ? (b.rows[0] as ComboRow).tierText : '混合',
      ...(tiers.size === 1 ? {} : { tierTitle: b.rows.map(r => `${r.effort}：${r.tierText}`).join('\n') }),
      ...(quota === undefined ? {} : { quota }), ...(tag === undefined ? {} : { tag }),
    }
  })
}
