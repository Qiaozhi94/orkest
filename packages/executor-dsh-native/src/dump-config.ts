/**
 * `dsh --profile <p> [--patch …] --dump-config` 输出的解析（F041 design §2.3「核验」、#50）。
 *
 * 输出是一份 YAML：顶层数组，每项一行（`id` / `name` / `disabled` / `config` / `inject`），`# == <来源>` 注释标出补丁层；
 * `!!js` 表达式**不求值**（dump 不 boot），解析成 {@link JsExpr} 原样比较。
 *
 * - 「启用」只认字面 `disabled: true` 为关闭；`disabled: !!js …`（如 `process.platform === 'win32'`）按启用计——与入库快照
 *   `expected-rows.json` 的取法一致（快照即按此口径从真实 dump 读出）。
 * - 只认顶层数组的项为行；`config` 里的列表项（如 provider 的 `models: - id: …`）不是行（Round 2 探针脚本按行首正则读，曾把
 *   模型 id 当成行，T015 改用 YAML 解析）。
 * - **输出只在内存里解析，不写日志、不落盘**（config 里可能有路由与引用名；F041-DOC-012）：本模块的错误文案不带任何 config 值。
 */

import { parseDocument, stringify } from 'yaml'
import type { ScalarTag } from 'yaml'

/** 一个未求值的 `!!js` 表达式。 */
export class JsExpr {
  readonly source: string
  constructor(source: string) {
    this.source = source
  }
}

/** YAML 的 `!!js` 标签（解析与生成补丁共用）。 */
export const JS_TAG: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  identify: (value: unknown) => value instanceof JsExpr,
  resolve: (source: string) => new JsExpr(source),
  stringify: item => (item.value as JsExpr).source,
}

/** dump 的一行（只取核验要用的字段）。 */
export interface DumpRow {
  readonly id: string
  readonly name: string | undefined
  /** 字面 `disabled: true`。 */
  readonly disabled: boolean
  readonly config: unknown
}

/**
 * 解析 dump；不是顶层数组或某项没有字符串 `id` 即抛（错误文案不带 config 值）。
 * @param text - dump 原文。
 */
export function parseDump(text: string): DumpRow[] {
  const doc = parseDocument(text, { customTags: [JS_TAG], prettyErrors: false })
  if (doc.errors.length > 0) throw new Error(`--dump-config 输出不是合法 YAML（${doc.errors.length} 处错误，首处在第 ${String(doc.errors[0]?.linePos?.[0]?.line ?? '?')} 行）`)
  const value: unknown = doc.toJS()
  if (!Array.isArray(value)) throw new Error('--dump-config 输出不是行数组')
  return value.map((item: unknown, index) => {
    if (typeof item !== 'object' || item === null || typeof (item as { id?: unknown }).id !== 'string') throw new Error(`--dump-config 第 ${String(index + 1)} 项没有行 id`)
    const row = item as { id: string; name?: unknown; disabled?: unknown; config?: unknown }
    return { id: row.id, name: typeof row.name === 'string' ? row.name : undefined, disabled: row.disabled === true, config: row.config }
  })
}

/**
 * 出现不止一次的行 id（排序；disabled 行也算）。dsh 装载时根组按 id 建表、同 id **后一行胜出**
 * （`vendor/loader/src/config/group.ts:51-53`）：home 级补丁层 `insert` 一个已有 id 的行即可换掉该行的包或把它停用，
 * 而去重后的 id 集合看不出（F041-CODE-001）。核验遇到任何重复 id 即 fail closed。
 */
export function duplicateIdsOf(rows: readonly DumpRow[]): string[] {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.id)) dup.add(row.id)
    seen.add(row.id)
  }
  return [...dup].sort()
}

/** 启用行：行 id → 包名（无 `name` 记 null）。调用方须先以 {@link duplicateIdsOf} 拒掉重复 id。 */
export function enabledRowsOf(rows: readonly DumpRow[]): Map<string, string | null> {
  return new Map(rows.filter(r => !r.disabled).map(r => [r.id, r.name ?? null] as const))
}

/**
 * 行的生效配置：只读**唯一**那一行；同 id 出现不止一次即抛（原因只写行 id）——不猜 dsh 装载哪一行（F041-CODE-001）。
 * @throws Error - 行 id 重复。
 */
export function configOf(rows: readonly DumpRow[], id: string): { readonly present: boolean; readonly config: unknown } {
  const hits = rows.filter(r => r.id === id)
  if (hits.length > 1) throw new Error(`--dump-config 里行 id 重复：${id}`)
  const hit = hits[0]
  return hit === undefined ? { present: false, config: undefined } : { present: true, config: hit.config }
}

/** 稳定的比较形：键排序、`!!js` 记为 `{"!!js": 源码}`、`undefined` 记为 null。 */
export function canonicalOf(value: unknown): string {
  return JSON.stringify(normalize(value))
}

function normalize(value: unknown): unknown {
  if (value instanceof JsExpr) return { '!!js': value.source }
  if (value === undefined) return null
  if (Array.isArray(value)) return value.map(normalize)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize((value as Record<string, unknown>)[key])]))
  }
  return value
}

/**
 * 两份配置不等时的差异路径（只列路径，不列值：值可能含路由与引用名）。
 * @param actual - dump 里的生效配置。
 * @param expected - 期望配置。
 */
export function differingPaths(actual: unknown, expected: unknown, prefix = ''): string[] {
  const a = normalize(actual)
  const e = normalize(expected)
  if (JSON.stringify(a) === JSON.stringify(e)) return []
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !('!!js' in v && Object.keys(v).length === 1)
  if (!isObj(a) || !isObj(e)) return [prefix === '' ? '(整体)' : prefix]
  const keys = [...new Set([...Object.keys(a), ...Object.keys(e)])].sort()
  return keys.flatMap(key => differingPaths(a[key], e[key], prefix === '' ? key : `${prefix}.${key}`))
}

/**
 * 生成补丁用的 YAML（`!!js` 原样写回）。
 * @param value - 补丁内容（顶层数组）。
 */
export function yamlOf(value: unknown): string {
  return stringify(value, { customTags: [JS_TAG], lineWidth: 0 })
}
