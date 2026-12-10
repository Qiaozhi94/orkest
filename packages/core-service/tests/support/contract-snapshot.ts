/**
 * F044 T005 —— 契约快照的读写与比对、按 JSON Schema 子集的严格解码（与 orkest-go 的 DTO 解码同一口径，NFR-005），
 * 以及每个样例的「必失败变体」（删一个必填字段 / 把一个枚举换成未知值）。
 *
 * 快照目录：仓库根 `tests/fixtures/mobile-contract/`（orkest-go 的 `tool/sync_contract.sh` 用 `git archive` 整目录取走，design §8）。
 * 重新生成：`ORKEST_UPDATE_CONTRACT=1`（见 README）；不设时逐字节比对，不一致即失败并列出差异路径。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { REPO_ROOT } from './contract-schema.ts'
import type { Schema } from './contract-schema.ts'

export const FIXTURE_DIR = join(REPO_ROOT, 'tests/fixtures/mobile-contract')
export const UPDATE_ENV = 'ORKEST_UPDATE_CONTRACT'
export const updating = (): boolean => process.env[UPDATE_ENV] === '1'
/** 「换成未知枚举值」变体用的值（任何真实枚举都不会取到它）。 */
export const UNKNOWN_ENUM = '__orkest_unknown__'

export const serialize = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

type Json = null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json }
const isObject = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v)
const esc = (k: string): string => k.replaceAll('~', '~0').replaceAll('/', '~1')

/** 两份 JSON 的差异路径（RFC 6901 指针；`-` 缺、`+` 多、`~` 值变）。 */
export function jsonDiff(expected: unknown, actual: unknown, at = ''): string[] {
  if (isObject(expected) && isObject(actual)) {
    const out: string[] = []
    for (const k of Object.keys(expected)) out.push(...(Object.hasOwn(actual, k) ? jsonDiff(expected[k], actual[k], `${at}/${esc(k)}`) : [`- ${at}/${esc(k)}`]))
    for (const k of Object.keys(actual)) if (!Object.hasOwn(expected, k)) out.push(`+ ${at}/${esc(k)}`)
    return out
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const out: string[] = []
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
      if (i >= actual.length) out.push(`- ${at}/${i}`)
      else if (i >= expected.length) out.push(`+ ${at}/${i}`)
      else out.push(...jsonDiff(expected[i], actual[i], `${at}/${i}`))
    }
    return out
  }
  return JSON.stringify(expected) === JSON.stringify(actual) ? [] : [`~ ${at === '' ? '/' : at}`]
}

/** 与入库快照逐字节比对，返回差异说明（空 = 一致）；不写盘。 */
export function diffAgainstStored(rel: string, value: unknown): string[] {
  const file = join(FIXTURE_DIR, rel)
  if (!existsSync(file)) return [`快照不存在：tests/fixtures/mobile-contract/${rel}（${UPDATE_ENV}=1 重新生成）`]
  const stored = readFileSync(file, 'utf8')
  if (stored === serialize(value)) return []
  const paths = jsonDiff(JSON.parse(stored), JSON.parse(serialize(value)))
  return [`${rel} 与入库快照不一致（${UPDATE_ENV}=1 重新生成后同步 orkest-go）`, ...(paths.length === 0 ? ['（仅格式 / 键序不同）'] : paths.slice(0, 40))]
}

/** 测试入口：`ORKEST_UPDATE_CONTRACT=1` 时写入快照，否则逐字节比对。 */
export function compareSnapshot(rel: string, value: unknown): string[] {
  if (!updating()) return diffAgainstStored(rel, value)
  const file = join(FIXTURE_DIR, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, serialize(value))
  return []
}

// ---------------------------------------------------------------- 严格解码（JSON Schema 子集）

const resolve = (s: Schema, root: Schema): Schema => {
  const ref = s.$ref
  if (typeof ref !== 'string') return s
  const name = ref.replace('#/$defs/', '')
  const def = (root.$defs as Record<string, Schema>)[name]
  if (def === undefined) throw new Error(`未知的 $ref：${ref}`)
  return resolve(def, root)
}

const typeOk = (v: unknown, t: unknown): boolean =>
  t === 'string' ? typeof v === 'string' : t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'boolean' ? typeof v === 'boolean'
    : t === 'null' ? v === null : t === 'array' ? Array.isArray(v) : t === 'object' ? isObject(v) : true

/** 联合里该值走哪个分支：有 `x-discriminator` 按它选；否则取第一个没有错误的分支。 */
function branchOf(v: unknown, s: Schema, root: Schema): Schema | undefined {
  const variants = (s.anyOf as Schema[]).map(x => resolve(x, root))
  const disc = s['x-discriminator']
  if (typeof disc === 'string' && isObject(v)) return variants.find(x => (x.properties as Record<string, Schema> | undefined)?.[disc]?.const === v[disc])
  return variants.find(x => schemaErrors(v, x, root).length === 0)
}

/** 值不符合形状的地方（空 = 能严格解码）：必填缺失、类型不符、枚举 / 常量不认识都算；多出的字段忽略。 */
export function schemaErrors(v: unknown, schema: Schema, root: Schema, at = ''): string[] {
  const s = resolve(schema, root)
  const here = at === '' ? '/' : at
  if (s.not !== undefined) return [`${here}：不允许有值`]
  if (Array.isArray(s.anyOf)) return branchOf(v, s, root) === undefined ? [`${here}：不匹配任何分支`] : schemaErrors(v, branchOf(v, s, root)!, root, at)
  if ('const' in s && v !== s.const) return [`${here}：应为 ${JSON.stringify(s.const)}`]
  if (Array.isArray(s.enum) && !s.enum.includes(v)) return [`${here}：未知枚举值 ${JSON.stringify(v)}`]
  if (s.type !== undefined && !typeOk(v, s.type)) return [`${here}：应为 ${String(s.type)}`]
  const out: string[] = []
  if (Array.isArray(v) && s.items !== undefined) v.forEach((x, i) => out.push(...schemaErrors(x, s.items as Schema, root, `${at}/${i}`)))
  if (isObject(v)) {
    const props = (s.properties ?? {}) as Record<string, Schema>
    for (const k of (s.required ?? []) as string[]) if (!Object.hasOwn(v, k)) out.push(`${at}/${esc(k)}：缺必填字段`)
    for (const [k, x] of Object.entries(v)) {
      if (props[k] !== undefined) out.push(...schemaErrors(x, props[k], root, `${at}/${esc(k)}`))
      else if (s.additionalProperties === false) out.push(`${at}/${esc(k)}：不允许的字段`)
      else if (isObject(s.additionalProperties)) out.push(...schemaErrors(x, s.additionalProperties as Schema, root, `${at}/${esc(k)}`))
    }
  }
  return out
}

export interface Mutations {
  /** 删掉这里的必填字段，严格解码必须失败。 */
  readonly dropRequired: readonly string[]
  /** 把这里的字符串枚举 / 常量换成 `__orkest_unknown__`，严格解码必须失败。 */
  readonly unknownEnum: readonly string[]
}

function collect(v: unknown, schema: Schema, root: Schema, at: string, out: { drop: string[]; enums: string[] }): void {
  let s = resolve(schema, root)
  if (Array.isArray(s.anyOf)) { const b = branchOf(v, s, root); if (b === undefined) return; s = resolve(b, root) }
  const enumLike = (Array.isArray(s.enum) && s.enum.every(x => typeof x === 'string')) || typeof s.const === 'string'
  if (enumLike && typeof v === 'string' && at !== '') out.enums.push(at)
  if (Array.isArray(v) && s.items !== undefined) v.forEach((x, i) => { collect(x, s.items as Schema, root, `${at}/${i}`, out) })
  if (!isObject(v)) return
  const props = (s.properties ?? {}) as Record<string, Schema>
  const required = new Set((s.required ?? []) as string[])
  for (const [k, x] of Object.entries(v)) {
    if (required.has(k)) out.drop.push(`${at}/${esc(k)}`)
    const sub = props[k] ?? (isObject(s.additionalProperties) ? s.additionalProperties as Schema : undefined)
    if (sub !== undefined) collect(x, sub, root, `${at}/${esc(k)}`, out)
  }
}

const unesc = (k: string): string => k.replaceAll('~1', '/').replaceAll('~0', '~')

/** 按 JSON 指针改一份深拷贝：`drop` 删键、否则把该处换成 `replacement`。 */
export function mutate(value: unknown, pointer: string, op: { readonly drop: true } | { readonly replacement: unknown }): unknown {
  const copy = structuredClone(value) as Record<string, unknown>
  const keys = pointer.split('/').slice(1).map(unesc)
  const last = keys.pop()!
  let node: Record<string, unknown> = copy
  for (const k of keys) node = node[k] as Record<string, unknown>
  if ('drop' in op) delete node[last]
  else node[last] = op.replacement
  return copy
}

/** 一个样例的必失败变体：只留下确实让严格解码失败的那些（README 写明 go 侧逐个回放）。 */
export function mutationsOf(value: unknown, schema: Schema, root: Schema): Mutations {
  const out = { drop: [] as string[], enums: [] as string[] }
  collect(value, schema, root, '', out)
  const fails = (changed: unknown): boolean => schemaErrors(changed, schema, root).length > 0
  return {
    dropRequired: out.drop.filter(p => fails(mutate(value, p, { drop: true }))),
    unknownEnum: out.enums.filter(p => fails(mutate(value, p, { replacement: UNKNOWN_ENUM }))),
  }
}
