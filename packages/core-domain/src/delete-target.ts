/**
 * F018 T010 — 删除红线的目标路径解析（spec FR-007、AC-005；design §5.7）。
 *
 * 删除类命令：`rm` `rmdir` `unlink`、`find … -delete` 与 `find … -exec rm …`；`xargs rm` 的目标来自标准输入。
 * `find -exec rm …` 的目标是查找根（`{}`）加删除命令自带的目标；`-execdir` / `-okdir` 在找到条目所在目录执行，
 * 其中的相对目标无法确定；`{}` 拼进路径（如 `{}/..`）无法确定（F018-CODE-002）。
 * `sh -c` / `bash -lc` 一类的脚本先展开（`bash-script.ts`），其中的删除同样判定；脚本解析不了或嵌套超限按无法确定。
 * - 起始目录取 `subject.cwd`：`reported` / `per_command` 可信；`unknown`（或缺 cwd、cwd 非绝对路径）时相对目标一律无法确定。
 *   **不用工作区冒充调用的实际 cwd。**
 * - 命令内前序 `cd` 在同一条命令里解析：`cd X && …` 之后的段在 X；`;` / `||` / 管道 / 子 shell 里的 `cd` 可能没生效，
 *   取「原目录 ∪ X」的并集，要求每个可能的起点都在工作区内（保守，不漏判）。
 * - 目标含变量、命令替换、`~`，或 glob 可能越出（以 `.` 开头的段、花括号、glob 之后再 `..`）→ 无法确定。
 * 「无法确定」与「越界」都是命中；无法确定对应判定顺序第 1 步，越界对应第 2 步（红线）。
 */
import { posix as path } from 'node:path'

import { isLiteralWord, STRIPPED_WRAPPERS, stripWrappers } from './bash-matcher.ts'
import type { ShellWord } from './bash-parse.ts'
import { parseShellForRedLines } from './bash-script.ts'

export type CwdSource = 'reported' | 'per_command' | 'unknown'

export const DELETE_COMMANDS = ['rm', 'rmdir', 'unlink'] as const

export type DeleteTargetReason =
  | 'no_delete'
  | 'inside_workspace'
  | 'outside_workspace'
  | 'unparseable'
  | 'cwd_unknown'
  | 'variable'
  | 'command_substitution'
  | 'tilde'
  | 'glob'
  | 'stdin_targets'

export interface DeleteTargetResult {
  readonly hit: boolean
  readonly reason: DeleteTargetReason
  /** 越界时为解析后的绝对路径；无法确定时为原样的目标词。 */
  readonly target?: string
}

export interface DeleteTargetInput {
  readonly command: string
  readonly cwd?: string
  readonly cwdSource: CwdSource
  /** 工作区绝对路径。 */
  readonly workspace: string
}

const UNKNOWN_REASONS = new Set<DeleteTargetReason>(['unparseable', 'cwd_unknown', 'variable', 'command_substitution', 'tilde', 'glob', 'stdin_targets'])
/** 可能执行其后删除命令的前缀命令；含全部固定包装器——带了解析不出的选项时剥离停住，仍要穿过它找删除（F018-CODE-003）。 */
const PASS_THROUGH = new Set<string>(['sudo', 'doas', 'env', 'exec', 'watch', 'setsid', 'ionice', 'flock', 'chroot', ...STRIPPED_WRAPPERS])
const DELETE_SET = new Set<string>(DELETE_COMMANDS)
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])
/** 未知起始目录的占位（不会与任何绝对路径相撞）。 */
const UNKNOWN_CWD = '\0unknown'

/** 无法确定类原因（判定顺序第 1 步「目标无法确定」）。 */
export function isDeleteTargetUnknown(reason: DeleteTargetReason): boolean {
  return UNKNOWN_REASONS.has(reason)
}

function baseName(w: ShellWord | undefined): string | undefined {
  return isLiteralWord(w) ? w.text.split('/').pop() : undefined
}

function isInside(workspace: string, target: string): boolean {
  const rel = path.relative(workspace, target)
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel))
}

/** 一组目标词：`cwdUnknown` 表示起点不是命令的 cwd（`-execdir`）；`reason` 表示整组无法确定。 */
interface TargetGroup {
  readonly words: readonly ShellWord[]
  readonly parents: boolean
  readonly cwdUnknown?: boolean
  readonly reason?: DeleteTargetReason
}

type Targets = readonly TargetGroup[] | 'stdin'

const CURRENT_DIR: ShellWord = { text: '.', expansion: false, substitution: false, glob: false, tilde: false, quoted: false }

/** `find` 一个 `-exec` 系列动作里删除命令的目标：`{}` 换成查找根，其余目标按动作的起点解析。 */
function findExecTargets(action: string, execWords: readonly ShellWord[], roots: readonly ShellWord[]): TargetGroup[] {
  const inner = deleteTargetsOf(stripWrappers(execWords))
  if (inner === undefined) return []
  if (inner === 'stdin') return [{ words: execWords.slice(0, 1), parents: false, reason: 'stdin_targets' }]
  const cwdUnknown = action === '-execdir' || action === '-okdir'
  return inner.flatMap(g => {
    const spliced = g.words.filter(w => w.text !== '{}' && w.text.includes('{}'))
    const literal = g.words.filter(w => !w.text.includes('{}'))
    return [
      // 占位目标沿用内层的 -p：`rmdir -p {}` 以查找根为起点向上删祖先（F018-CODE-002 Round 2）
      ...(g.words.some(w => w.text === '{}') ? [{ words: roots, parents: g.parents }] : []),
      ...(spliced.length > 0 ? [{ words: spliced, parents: false, reason: 'unparseable' as const }] : []),
      { ...g, words: literal, cwdUnknown: cwdUnknown || g.cwdUnknown },
    ]
  })
}

/** 识别删除调用并给出目标词；不是删除命令时返回 undefined。 */
function deleteTargetsOf(words: readonly ShellWord[]): Targets | undefined {
  const name = baseName(words[0])
  if (name === undefined) return undefined
  if (DELETE_SET.has(name)) {
    const targets: ShellWord[] = []
    let endOfOptions = false
    let parents = false
    for (const w of words.slice(1)) {
      if (!endOfOptions && isLiteralWord(w) && w.text === '--') endOfOptions = true
      else if (!endOfOptions && isLiteralWord(w) && w.text.length > 1 && w.text.startsWith('-')) parents ||= name === 'rmdir' && /^(--parents|-[a-z]*p[a-z]*)$/.test(w.text)
      else targets.push(w)
    }
    return [{ words: targets, parents }]
  }
  if (name === 'find') {
    let k = 1
    while (/^-([HLP]|D|O\d*)$/.test(words[k]?.text ?? '')) k += words[k]?.text === '-D' ? 2 : 1
    const roots: ShellWord[] = []
    while (words[k] !== undefined && !/^[-(!]/.test((words[k] as ShellWord).text)) roots.push(words[k++] as ShellWord)
    const rest = words.slice(k)
    const rootWords = roots.length > 0 ? roots : [CURRENT_DIR]
    const groups: TargetGroup[] = rest.some(w => w.text === '-delete') ? [{ words: rootWords, parents: false }] : []
    for (let j = 0; j < rest.length; j++) {
      const action = (rest[j] as ShellWord).text
      if (!FIND_EXEC.has(action)) continue
      // 结束符是 `;`，或紧跟 `{}` 的 `+`（批处理形态）；其余 `+` 是普通参数（F018-CODE-002 Round 2）
      const end = rest.findIndex((w, i) => i > j && (w.text === ';' || (w.text === '+' && rest[i - 1]?.text === '{}')))
      groups.push(...findExecTargets(action, rest.slice(j + 1, end === -1 ? undefined : end), rootWords))
      if (end === -1) break
      j = end
    }
    return groups.length > 0 ? groups : undefined
  }
  if (PASS_THROUGH.has(name)) {
    const k = words.findIndex((w, j) => j > 0 && (DELETE_SET.has(baseName(w) ?? '') || baseName(w) === 'find'))
    return k === -1 ? undefined : deleteTargetsOf(words.slice(k))
  }
  return undefined
}

/** glob 的静态基目录：可能越出时返回 undefined。 */
function globBase(text: string): string | undefined {
  if (/[{}]/.test(text)) return undefined
  const segments = text.split('/')
  const at = segments.findIndex(s => /[*?[]/.test(s))
  if (at === -1) return text
  if ((segments[at] as string).startsWith('.') || segments.slice(at + 1).includes('..')) return undefined
  const base = segments.slice(0, at).join('/')
  return base === '' ? (text.startsWith('/') ? '/' : '.') : base
}

/** 一个目标在各可能起点下解析出的绝对路径；无法确定时返回原因。 */
function resolveTarget(w: ShellWord, cwds: ReadonlySet<string>, parents: boolean): string[] | DeleteTargetReason {
  if (w.substitution) return 'command_substitution'
  if (w.expansion) return 'variable'
  if (w.tilde) return 'tilde'
  const text = w.glob ? globBase(w.text) : w.text
  if (text === undefined) return 'glob'
  const chain = [text]
  if (parents) for (let p = path.dirname(text); p !== '.' && p !== chain[chain.length - 1]; p = path.dirname(p)) chain.push(p)
  if (path.isAbsolute(text)) return chain.map(p => path.resolve(p))
  if (cwds.has(UNKNOWN_CWD)) return 'cwd_unknown'
  return [...cwds].flatMap(cwd => chain.map(p => path.resolve(cwd, p)))
}

/** `cd` / `pushd` / `popd` 之后的可能目录；不是切目录命令时返回 undefined。 */
function cdDestinations(words: readonly ShellWord[], cwds: ReadonlySet<string>): Set<string> | undefined {
  const name = words[0]?.text
  if (name === 'popd') return new Set([UNKNOWN_CWD])
  if (name !== 'cd' && name !== 'pushd') return undefined
  const arg = words.slice(1).find(w => !/^-[LPe@]+$/.test(w.text))
  if (!isLiteralWord(arg) || arg.text === '-') return new Set([UNKNOWN_CWD])
  if (path.isAbsolute(arg.text)) return new Set([path.resolve(arg.text)])
  return new Set([...cwds].map(cwd => (cwd === UNKNOWN_CWD ? cwd : path.resolve(cwd, arg.text))))
}

/** 判断一条命令的删除目标是否越出工作区或无法确定。 */
export function checkDeleteTarget(input: DeleteTargetInput): DeleteTargetResult {
  const parsed = parseShellForRedLines(input.command)
  if (!parsed.ok) return parsed.reason === 'empty' ? { hit: false, reason: 'no_delete' } : { hit: true, reason: 'unparseable' }
  const workspace = path.isAbsolute(input.workspace) ? path.resolve(input.workspace) : undefined
  const trusted = input.cwdSource !== 'unknown' && input.cwd !== undefined && path.isAbsolute(input.cwd)
  let cwds = new Set([trusted ? path.resolve(input.cwd as string) : UNKNOWN_CWD])
  let pending = new Set<string>()
  let unknown: DeleteTargetResult | undefined
  let outside: DeleteTargetResult | undefined
  let sawDelete = false
  for (const cmd of parsed.commands) {
    const words = stripWrappers(cmd.words)
    const xargs = cmd.words.findIndex(w => w.text === 'xargs')
    const targets: Targets | undefined = xargs !== -1 && cmd.words.slice(xargs + 1).some(w => DELETE_SET.has(baseName(w) ?? '')) ? 'stdin' : deleteTargetsOf(words)
    if (targets === 'stdin') unknown ??= { hit: true, reason: 'stdin_targets' }
    else if (targets !== undefined) {
      sawDelete = true
      for (const group of targets) {
        if (group.reason !== undefined) unknown ??= { hit: true, reason: group.reason, target: group.words[0]?.text }
        else {
          for (const w of group.words) {
            const from = group.cwdUnknown === true ? new Set([UNKNOWN_CWD]) : cwds
            const resolved = workspace === undefined ? 'cwd_unknown' : resolveTarget(w, from, group.parents)
            if (typeof resolved === 'string') unknown ??= { hit: true, reason: resolved, target: w.text }
            else {
              const out = resolved.find(p => !isInside(workspace as string, p))
              if (out !== undefined) outside ??= { hit: true, reason: 'outside_workspace', target: out }
            }
          }
        }
      }
    }
    const dest = cdDestinations(words, cwds)
    if (dest !== undefined && !cmd.nested && cmd.joiner === '&&') {
      pending = new Set([...pending, ...cwds])
      cwds = dest
    } else if (dest !== undefined || cmd.joiner !== '&&') {
      cwds = new Set([...cwds, ...(dest ?? []), ...pending])
      pending = new Set()
    }
  }
  return unknown ?? outside ?? (sawDelete ? { hit: false, reason: 'inside_workspace' } : { hit: false, reason: 'no_delete' })
}
