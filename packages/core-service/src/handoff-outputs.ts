/**
 * F015 T012 — `handoff.outputs` 的受理（spec FR-005 / IR-005；design §4「`handoff` 的 `outputs` 参数」）。
 *
 * - 调用时只做与时机无关的判定：路径形状（invalid_path）、存在时 realpath 落在工作区外（outside_workspace）、目录（is_directory）、
 *   符号链接（symlink）、独立 Room（no_task）。**还不存在的路径先接纳**——成员可能先声明后写，执行结束时结算。
 * - 结果随该次调用记在 `HandoffSuggestion.declared_outputs`；同一执行的有效声明 = 全部调用（不论 verdict）的并集，同一路径以
 *   最后一次的标题为准（声明是事实报告，与建议是否被采纳无关）。
 * - 读盘时的完整校验（O_NOFOLLOW + fd 真实路径复核）在执行结束的结算里重做，这里只为及时告诉成员。
 */
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, sep } from 'node:path'

import type { DeclaredOutputCallRejection, DeclaredOutputs } from '@qiaozhi/orkest-contracts'
import type { HandoffSuggestion } from '@qiaozhi/orkest-core-domain'

export const MAX_DECLARED_OUTPUTS = 20
const MAX_TITLE = 120

/** `handoff` schema 里的 `outputs`（Codex 的工具声明随 thread 固化，旧会话没有它）。 */
export const OUTPUTS_SCHEMA = Object.freeze({
  type: 'array',
  maxItems: MAX_DECLARED_OUTPUTS,
  description: '本次交付的文件（工作区相对路径）。会在本轮结束时以当时的内容登记为产出；不确定是否交付的文件不要列。',
  items: {
    type: 'object',
    required: ['path'],
    properties: { path: { type: 'string' }, title: { type: 'string', maxLength: MAX_TITLE } },
    additionalProperties: false,
  },
})

const REASON_TEXT: Readonly<Record<DeclaredOutputCallRejection, string>> = {
  invalid_path: '路径不合法（须为工作区内的相对路径）',
  outside_workspace: '在工作区之外',
  is_directory: '是目录，请列出具体文件',
  symlink: '是符号链接',
  no_task: '独立 Room 不登记产出',
}

/** 工作区相对路径的形状校验与 POSIX 规范化；不合法返回 undefined。 */
export function normalizeDeclaredPath(input: string): string | undefined {
  if (input.trim() === '' || input.includes('\u0000')) return undefined
  const slashed = input.replaceAll('\\', '/')
  if (slashed.startsWith('/') || isAbsolute(input) || /^[a-zA-Z]:/u.test(slashed)) return undefined
  const normalized = posix.normalize(slashed).replace(/\/+$/u, '')
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return undefined
  return normalized
}

/**
 * 规范化一次调用的 `outputs`。没有 `outputs` 字段返回 undefined（记录里不写，旧行为不变）。
 * @param workspace - 工作区目录；缺省时只做形状校验（单测装配）。
 */
export async function declaredOutputsOf(raw: unknown, opts: { readonly workspace?: string; readonly hasTask: boolean }): Promise<DeclaredOutputs | undefined> {
  if (raw === undefined) return undefined
  const rejected: { path: string; reason: DeclaredOutputCallRejection }[] = []
  const accepted = new Map<string, { path: string; title?: string }>()
  if (!Array.isArray(raw)) return { accepted: [], rejected: [{ path: typeof raw === 'string' ? raw : JSON.stringify(raw) ?? '', reason: 'invalid_path' }] }
  const root = opts.workspace === undefined ? undefined : await realpath(opts.workspace).catch(() => undefined)
  for (const [index, item] of raw.entries()) {
    const pathText = item !== null && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string' ? (item as { path: string }).path : undefined
    if (pathText === undefined || index >= MAX_DECLARED_OUTPUTS) { rejected.push({ path: pathText ?? String(JSON.stringify(item) ?? ''), reason: 'invalid_path' }); continue }
    if (!opts.hasTask) { rejected.push({ path: pathText, reason: 'no_task' }); continue }
    const path = normalizeDeclaredPath(pathText)
    if (path === undefined) { rejected.push({ path: pathText, reason: 'invalid_path' }); continue }
    const reason = root === undefined ? undefined : await fsRejectionOf(root, path)
    if (reason !== undefined) { rejected.push({ path: pathText, reason }); continue }
    const titleRaw = (item as { title?: unknown }).title
    const title = typeof titleRaw === 'string' && titleRaw.trim() !== '' ? titleRaw.trim().slice(0, MAX_TITLE) : undefined
    accepted.delete(path)
    accepted.set(path, { path, ...(title === undefined ? {} : { title }) })
  }
  // 去重后按首次出现的位置排序（标题取最后一次）。
  const order = raw.map(item => normalizeDeclaredPath(String((item as { path?: unknown } | null)?.path ?? '')))
  const list = [...accepted.values()].sort((a, b) => order.indexOf(a.path) - order.indexOf(b.path))
  return { accepted: list, rejected }
}

async function fsRejectionOf(root: string, path: string): Promise<DeclaredOutputCallRejection | undefined> {
  const absolute = join(root, ...path.split('/'))
  const stat = await lstat(absolute).catch(() => undefined)
  if (stat === undefined) return undefined // 还不存在：先接纳，结束时结算
  if (stat.isSymbolicLink()) return 'symlink'
  const real = await realpath(absolute).catch(() => undefined)
  if (real === undefined) return undefined
  const rel = relative(root, real)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return 'outside_workspace'
  if (stat.isDirectory()) return 'is_directory'
  return undefined
}

/** 同一执行的有效声明：全部调用的并集，同一路径以最后一次（call_seq 最大）的标题为准，顺序按首次声明。 */
export function effectiveDeclaredOutputs(suggestions: readonly HandoffSuggestion[], executionId: string): readonly { readonly path: string; readonly title?: string }[] {
  const out = new Map<string, { path: string; title?: string }>()
  const calls = suggestions.filter(s => s.execution_id === executionId && s.declared_outputs !== undefined).sort((a, b) => a.call_seq - b.call_seq)
  for (const s of calls) {
    for (const o of s.declared_outputs?.accepted ?? []) {
      const prev = out.get(o.path)
      out.set(o.path, { path: o.path, ...(o.title === undefined ? (prev?.title === undefined ? {} : { title: prev.title }) : { title: o.title }) })
    }
  }
  return [...out.values()]
}

/** 应答文本里关于交付件的说明（没有 outputs 时为空串，旧应答原样）。 */
export function declaredOutputsNote(declared: DeclaredOutputs | undefined): string {
  if (declared === undefined) return ''
  const parts: string[] = []
  if (declared.accepted.length > 0) parts.push(`交付件将在本轮结束时以当时的内容登记：${declared.accepted.map(o => o.path).join('、')}`)
  if (declared.rejected.length > 0) parts.push(`以下交付件未接收：${declared.rejected.map(r => `${r.path === '' ? '（空路径）' : r.path}（${REASON_TEXT[r.reason]}）`).join('；')}`)
  return parts.length === 0 ? '' : `；${parts.join('；')}`
}
