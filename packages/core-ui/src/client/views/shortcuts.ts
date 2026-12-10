/** F038: structural subset of dsh's public shortcuts contract; no provider implementation is bundled. */
export type Shortcut = 'new' | 'search'
export interface ShortcutScope {
  active(): boolean
  contains(target: EventTarget | null): boolean
  shortcuts?(): ShortcutService | undefined
  subscribeShortcuts?(listener: () => void): () => void
}
export interface ShortcutContext {
  target: Element | null
  region: 'page' | 'editable' | 'terminal'
  modal: string | null
}
export interface ShortcutBinding { code: string; modifiers: readonly string[] }
export interface ShortcutCommand {
  id: string
  label(): string
  aliases: readonly string[]
  defaults: Readonly<Record<string, ShortcutBinding>>
  regions: readonly ('page' | 'editable' | 'terminal')[]
  modals: readonly string[]
  resolve(context: ShortcutContext): { status: 'pass' } | { status: 'blocked'; reason: string } | { status: 'handled'; run(): void }
}
export interface ShortcutRow {
  id: string
  binding: ShortcutBinding | null
  keys: readonly string[]
  aria?: string | undefined
  issue: string | null
  conflicts: readonly string[]
}
interface Snapshot<T> { getSnapshot(): T; subscribe(listener: () => void): () => void }
export interface ShortcutService {
  register(command: ShortcutCommand): () => void
  catalog: Snapshot<readonly ShortcutRow[]>
  config: Snapshot<{ status: string }>
}

/** Native Windows/macOS priority bypasses regions/modals: resolve must enforce these guards itself. */
export function commandOf(which: Shortcut, handler: () => void, scope: ShortcutScope,
  doc: Pick<Document, 'body' | 'documentElement'> = document): ShortcutCommand {
  const binding = { code: which === 'new' ? 'Comma' : 'Period', modifiers: ['primary', 'shift'] }
  return {
    id: `orkest.${which}`, label: () => which === 'new' ? 'Orkest 新建' : 'Orkest 搜索', aliases: ['orkest', 'orkest', which],
    defaults: Object.fromEntries(['desktop', 'web'].flatMap(runtime => ['windows', 'macos', 'linux'].map(platform => [`${runtime}:${platform}`, binding]))),
    regions: ['page', 'editable'], modals: [],
    resolve(context) {
      if (!scope.active() || (context.target !== null && context.target !== doc.body && context.target !== doc.documentElement && !scope.contains(context.target))) return { status: 'pass' }
      if (context.modal !== null || context.region === 'terminal') return { status: 'blocked', reason: '请先关闭对话框或离开终端' }
      // Capture the current handler at resolution; dsh owns repeat/consumption/configuration arbitration.
      return { status: 'handled', run: handler }
    },
  }
}

/**
 * 键名拼成一段可读文字（悬停提示用）：dsh 在 Windows 上已插好「+」、macOS 是符号键（⌘⇧）直接相连；Linux 给的是不带「+」
 * 的单词键，这里补「+」（BUG-20261017009）。
 */
export function keysTextOf(keys: readonly string[]): string {
  if (keys.includes('+') || keys.every(k => k.length <= 1)) return keys.join('')
  return keys.join('+')
}

export function shortcutHintOf(row: ShortcutRow | undefined, status: string): { text: string; title: string; keys?: readonly string[]; 'aria-keyshortcuts'?: string } {
  const unavailable = status !== 'ready' || row === undefined || row.issue !== null
  const text = unavailable ? '快捷键不可用' : row.conflicts.length > 0 ? '快捷键冲突' : row.binding === null ? '未绑定' : row.keys.join('')
  // BUG-20261017009：可见部分照 dsh 原生画成分开的键帽（`keys`，见 shortcut-hint.tsx）；悬停提示用带「+」的可读文字。
  const bound = !unavailable && row.conflicts.length === 0 && row.binding !== null
  return { text, title: bound ? keysTextOf(row.keys) : text, ...(bound ? { keys: row.keys } : {}), ...(!unavailable && row.conflicts.length === 0 && row.binding !== null && row.aria !== undefined ? { 'aria-keyshortcuts': row.aria } : {}) }
}
