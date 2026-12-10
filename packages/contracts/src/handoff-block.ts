/**
 * 文本交接块（F040 FR-011 / design §4「宿主工具通道」）：OpenCode 2.x 成员的 MCP 只能经 Code Mode 到达，而 Code Mode 关闭，
 * `handoff` 改由成员在回答末尾写 `<orkest-handoff>{…}</orkest-handoff>`。适配器解析它产出 `observed` 调用，Core 回答投影
 * 用同一口径剔除它——两边**只经本文件**判定，口径不会分叉。
 *
 * 规则：调用方只传**最后一条 assistant 消息**的正文（工具结果里的块因此不认）；只认其中**最后一个**块，且块后只允许空白；
 * 块内 JSON 按 handoff 的入参 schema 严格校验（类型、必填、枚举、长度 / 个数 / 下限 / pattern、不许多余字段）。
 * 最后一个块不合格即整体不认，不退回前一个块；不认的块不剔除（用户看得见原文）。适配器每轮发结论事件 `orkest/handoff-block`，Core 的剔除与提示只依据它（F040-CODE-006）。
 */

import type { ExecutorEvent, ExecutorEventDraft } from './executor-events.ts'

export const HANDOFF_BLOCK_OPEN = '<orkest-handoff>'
export const HANDOFF_BLOCK_CLOSE = '</orkest-handoff>'

export type HandoffBlockParse =
  | { readonly kind: 'none' }
  | { readonly kind: 'valid'; readonly args: unknown }
  | { readonly kind: 'invalid'; readonly reason: string }

type Schema = Readonly<Record<string, unknown>>

interface Located { readonly start: number; readonly result: HandoffBlockParse }

function locate(text: string, schema: Schema): Located | undefined {
  const open = text.lastIndexOf(HANDOFF_BLOCK_OPEN)
  if (open < 0) return undefined
  const bodyStart = open + HANDOFF_BLOCK_OPEN.length
  const close = text.indexOf(HANDOFF_BLOCK_CLOSE, bodyStart)
  if (close < 0) return { start: open, result: { kind: 'invalid', reason: '交接块未闭合' } }
  if (text.slice(close + HANDOFF_BLOCK_CLOSE.length).trim() !== '') return { start: open, result: { kind: 'invalid', reason: '交接块不在回答末尾（块后还有正文）' } }
  let args: unknown
  try { args = JSON.parse(text.slice(bodyStart, close)) } catch { return { start: open, result: { kind: 'invalid', reason: '交接块内容不是合法 JSON' } } }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return { start: open, result: { kind: 'invalid', reason: '交接块内容不是 JSON 对象' } }
  const problem = check(args, schema, '')
  return { start: open, result: problem === undefined ? { kind: 'valid', args } : { kind: 'invalid', reason: `交接块不合格：${problem}` } }
}

/** 解析回答末尾的交接块：没有块 → none；合格 → 入参；其余 → invalid 并写明原因。 */
export function parseTrailingHandoffBlock(text: string, schema: Schema): HandoffBlockParse {
  return locate(text, schema)?.result ?? { kind: 'none' }
}

/** 剔除回答末尾**合格**的交接块（与 {@link parseTrailingHandoffBlock} 同一判定）；其余原样返回。 */
export function stripTrailingHandoffBlock(text: string, schema: Schema): string {
  const found = locate(text, schema)
  return found?.result.kind === 'valid' ? text.slice(0, found.start).trimEnd() : text
}

// ---------------------------------------------------------------- 最小 JSON Schema 校验（handoff 入参用到的关键字）

const nameOf = (path: string): string => path === '' ? '入参' : path

function check(value: unknown, schema: Schema, path: string): string | undefined {
  const type = schema['type']
  const label = nameOf(path)
  if (type === 'string' && typeof value !== 'string') return `${label} 应为字符串`
  if (type === 'integer' && !Number.isInteger(value)) return `${label} 应为整数`
  if (type === 'number' && typeof value !== 'number') return `${label} 应为数字`
  if (type === 'boolean' && typeof value !== 'boolean') return `${label} 应为布尔值`
  if (type === 'array' && !Array.isArray(value)) return `${label} 应为数组`
  if (type === 'object' && (value === null || typeof value !== 'object' || Array.isArray(value))) return `${label} 应为对象`
  const choices = schema['enum']
  if (Array.isArray(choices) && !choices.includes(value)) return `${label} 不在可选值（${choices.join(' / ')}）里`
  if (typeof value === 'string') return checkString(value, schema, label)
  if (typeof value === 'number' && typeof schema['minimum'] === 'number' && value < schema['minimum']) return `${label} 小于 ${schema['minimum']}`
  if (Array.isArray(value)) return checkArray(value, schema, path)
  if (value !== null && typeof value === 'object') return checkObject(value as Record<string, unknown>, schema, path)
  return undefined
}

function checkString(value: string, schema: Schema, label: string): string | undefined {
  if (typeof schema['maxLength'] === 'number' && value.length > schema['maxLength']) return `${label} 超过 ${schema['maxLength']} 字`
  if (typeof schema['pattern'] === 'string' && !new RegExp(schema['pattern'], 'u').test(value)) return `${label} 格式不对`
  return undefined
}

function checkArray(value: readonly unknown[], schema: Schema, path: string): string | undefined {
  if (typeof schema['maxItems'] === 'number' && value.length > schema['maxItems']) return `${nameOf(path)} 超过 ${schema['maxItems']} 项`
  const items = schema['items']
  if (items === null || typeof items !== 'object') return undefined
  for (const [i, item] of value.entries()) {
    const problem = check(item, items as Schema, `${path}[${i}]`)
    if (problem !== undefined) return problem
  }
  return undefined
}

function checkObject(value: Readonly<Record<string, unknown>>, schema: Schema, path: string): string | undefined {
  const properties = (schema['properties'] ?? {}) as Readonly<Record<string, Schema>>
  const prefix = path === '' ? '' : `${path}.`
  // F040-CODE-005：只认自有属性——`properties['constructor']` 之类会取到 Object.prototype 上的成员，不能当成「声明过的字段」。
  for (const key of Array.isArray(schema['required']) ? schema['required'] as string[] : []) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) return `缺少 ${prefix}${key}`
  }
  for (const [key, v] of Object.entries(value)) {
    const sub = Object.hasOwn(properties, key) ? properties[key] : undefined
    if (sub === undefined) {
      if (schema['additionalProperties'] === false) return `多余字段 ${prefix}${key}`
      continue
    }
    const problem = check(v, sub, `${prefix}${key}`)
    if (problem !== undefined) return problem
  }
  return undefined
}

// ---------------------------------------------------------------- 适配器的结论（F040-CODE-006）

/**
 * 适配器每轮正常结束时对交接块的结论（`raw.sourceType`）：Core 的剔除与「未采纳」提示**只依据它**，不对回答正文重判——
 * 两边的分段口径不同（适配器按 messageId / 工具调用断段，Core 的回答跨消息拼接），重判会把块静默剔除。
 */
export const HANDOFF_BLOCK_VERDICT_SOURCE = 'orkest/handoff-block'

export type HandoffBlockVerdict =
  | { readonly verdict: 'accepted' }
  | { readonly verdict: 'rejected'; readonly reason: string }
  | { readonly verdict: 'none' }

export function handoffBlockVerdictEvent(v: HandoffBlockVerdict): ExecutorEventDraft & { kind: 'raw' } {
  return { kind: 'raw', sourceType: HANDOFF_BLOCK_VERDICT_SOURCE, payload: v.verdict === 'rejected' ? { verdict: 'rejected', reason: v.reason } : { verdict: v.verdict } }
}

/** 从事件里读结论；不是结论事件或形状不在封闭集合内 → undefined（不猜）。 */
export function handoffBlockVerdictOf(event: ExecutorEvent): HandoffBlockVerdict | undefined {
  if (event.kind !== 'raw' || event.sourceType !== HANDOFF_BLOCK_VERDICT_SOURCE) return undefined
  const p = event.payload
  if (typeof p !== 'object' || p === null || Array.isArray(p)) return undefined
  const keys = Object.keys(p)
  const { verdict, reason } = p as { verdict?: unknown; reason?: unknown }
  if (verdict === 'rejected') return typeof reason === 'string' && keys.length === 2 ? { verdict, reason } : undefined
  return (verdict === 'accepted' || verdict === 'none') && keys.length === 1 ? { verdict } : undefined
}
