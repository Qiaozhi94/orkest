/**
 * BUG-20261017002：执行过程改成人话（纯函数，node 单测覆盖）。
 * - `toolLineOf`：一个工具调用一行——命令只取首行并截断、文件只显示路径末两段，不铺原始入参 JSON。
 * - `toolSummaryOf`：折叠区标题的分类计数。
 * - `sideEffectsOf`：提交、推送、删除这类有副作用的命令单独列出（不经审批也可能发生，如本机 `permissions.allow` 例外）。
 * - `currentStepOf`：执行中「最后一个还没有结果的工具调用」= 当前步骤。
 * 工具名按各执行器实际形态归类（Claude：Bash / Read / Edit…；Codex：exec_command / patch_apply；OpenCode / zcode：小写名）。
 * @module @qiaozhi/orkest-core-ui/client/views/tool-line-model
 */

export type ToolKind = 'command' | 'read' | 'write' | 'edit' | 'search' | 'host' | 'other'
export interface ToolLine { readonly kind: ToolKind; readonly text: string }

const MAX = 80

function parse(detailJson: string | undefined): Record<string, unknown> {
  if (detailJson === undefined) return {}
  try {
    const v: unknown = JSON.parse(detailJson)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}
  } catch { return {} }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

/** 路径末两段（绝对路径里的工作区前缀对用户没有信息量）。 */
function shortPath(p: string): string {
  const parts = p.split('/').filter(s => s.length > 0)
  return parts.slice(-2).join('/')
}

/** 剥掉 `bash -lc '…'` 一类包装，取首行并截断。 */
function commandText(raw: unknown): string | undefined {
  const joined = Array.isArray(raw) ? raw.filter(x => typeof x === 'string').join(' ') : str(raw)
  if (joined === undefined) return undefined
  const unwrapped = /^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/u.exec(joined.trim())?.[2] ?? joined.trim()
  const lines = unwrapped.split('\n')
  const first = lines[0] ?? ''
  const cut = first.length > MAX ? `${first.slice(0, MAX)}…` : first
  return lines.length > 1 && first.length <= MAX ? `${cut} …` : cut
}

function pathOf(input: Record<string, unknown>): string | undefined {
  return str(input.file_path) ?? str(input.filePath) ?? str(input.path)
}

export function toolLineOf(name: string | undefined, detailJson: string | undefined): ToolLine {
  const rawName = (name ?? '').trim()
  const n = rawName.toLowerCase()
  const input = parse(detailJson)
  if (n.includes('handoff')) return { kind: 'host', text: '提交交接建议' }
  if (n === 'toolsearch') return { kind: 'host', text: '加载工具' }
  const prefixed = /^(Read|Edit|Write|Delete|File)\s+(.+)$/u.exec(rawName)
  if (prefixed?.[1] !== undefined && prefixed[2] !== undefined) {
    const p = shortPath(prefixed[2].trim())
    if (prefixed[1] === 'Read') return { kind: 'read', text: `读取 ${p}` }
    if (prefixed[1] === 'Write') return { kind: 'write', text: `写入 ${p}` }
    if (prefixed[1] === 'Edit' || prefixed[1] === 'Delete') return { kind: 'edit', text: `修改 ${p}` }
    if ('old_string' in input || 'new_string' in input || 'edits' in input || 'diff' in input) return { kind: 'edit', text: `修改 ${p}` }
    if ('content' in input) return { kind: 'write', text: `写入 ${p}` }
    return { kind: 'read', text: `读取 ${p}` }
  }
  if (['bash', 'shell', 'exec_command', 'command', 'run_command'].includes(n)) {
    const cmd = commandText(input.command ?? input.cmd)
    return { kind: 'command', text: cmd === undefined ? '运行命令' : `运行 ${cmd}` }
  }
  if (n === 'read' || n === 'read_file' || n === 'view') {
    const p = pathOf(input)
    return { kind: 'read', text: p === undefined ? '读取文件' : `读取 ${shortPath(p)}` }
  }
  if (n === 'write' || n === 'write_file' || n === 'create') {
    const p = pathOf(input)
    return { kind: 'write', text: p === undefined ? '写入文件' : `写入 ${shortPath(p)}` }
  }
  if (['edit', 'multiedit', 'patch_apply', 'apply_patch', 'patch', 'str_replace'].includes(n)) {
    const changes = Array.isArray(input.changes) ? input.changes.flatMap(c => (typeof c === 'object' && c !== null && str((c as Record<string, unknown>).path) !== undefined ? [String((c as Record<string, unknown>).path)] : [])) : []
    const p = pathOf(input) ?? changes[0]
    const more = changes.length > 1 ? ` 等 ${String(changes.length)} 个文件` : ''
    return { kind: 'edit', text: p === undefined ? '修改文件' : `修改 ${shortPath(p)}${more}` }
  }
  if (['grep', 'glob', 'search', 'find', 'list', 'ls'].includes(n)) {
    const q = str(input.pattern) ?? str(input.query) ?? str(input.path)
    return { kind: 'search', text: q === undefined ? '搜索' : `搜索 ${q.length > MAX ? `${q.slice(0, MAX)}…` : q}` }
  }
  return { kind: 'other', text: name ?? '工具' }
}

const LABELS: readonly (readonly [ToolKind, (n: number) => string])[] = [
  ['command', n => `运行 ${String(n)} 条命令`],
  ['read', n => `读取 ${String(n)} 个文件`],
  ['write', n => `写入 ${String(n)} 个文件`],
  ['edit', n => `修改 ${String(n)} 次`],
  ['search', n => `搜索 ${String(n)} 次`],
  ['other', n => `其它 ${String(n)} 项`],
]

export function toolSummaryOf(lines: readonly ToolLine[], failed: number): string {
  const parts = LABELS.flatMap(([kind, label]) => {
    const n = lines.filter(l => l.kind === kind).length
    return n === 0 ? [] : [label(n)]
  })
  if (failed > 0) parts.push(`${String(failed)} 项失败`)
  return parts.join(' · ')
}

const EFFECTS: readonly (readonly [RegExp, string])[] = [
  [/\bgit\s+commit\b/u, '提交了代码（git commit）'],
  [/\bgit\s+push\b/u, '推送了代码（git push）'],
  [/(^|[\s;&|])rm\s/u, '删除了文件（rm）'],
]

export function sideEffectsOf(lines: readonly ToolLine[]): string[] {
  const cmds = lines.filter(l => l.kind === 'command').map(l => l.text)
  return EFFECTS.flatMap(([re, label]) => (cmds.some(c => re.test(c)) ? [label] : []))
}

export function currentStepOf(items: readonly { readonly kind: string; readonly callId?: string; readonly name?: string; readonly detailJson?: string }[]): { readonly callId: string; readonly text: string } | undefined {
  const done = new Set(items.filter(i => i.kind === 'tool_result' && i.callId !== undefined).map(i => i.callId))
  const open = [...items].reverse().find(i => i.kind === 'tool_use' && i.callId !== undefined && !done.has(i.callId))
  return open?.callId === undefined ? undefined : { callId: open.callId, text: toolLineOf(open.name, open.detailJson).text }
}
