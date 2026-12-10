/**
 * F018 T010 — 预置只读包与默认红线（spec FR-004 / FR-007；design §3 `tasks.red_lines`、§5.9；R-007 §2.2 第 7 条）。
 *
 * - **预置只读包**：照搬 Claude Code 内置只读集，连同其例外清单——带写能力 flag 的命令（`find` `git`）遇未加引号的
 *   glob、`cd` 到别的目录再跑 `git`、改写 `PATH` / `IFS` 等特殊变量、`find` 带 `-exec` / `-delete` 等写动作；
 *   例外一律不命中、按档处理。`sed -i` / `sort` 不在包内，自然不命中。
 * - **默认红线**：`force_push`（强推远端）与 `delete_outside_workspace`（删除工作区外文件）。两条都是内置判定，
 *   按 `id` 走专用匹配器（强推见 `isForcePush`，删除见 `delete-target.ts`）；`pattern` 只作展示。
 */
import { allowView, denyViews, stripWrappers } from './bash-matcher.ts'
import type { ShellCommand, ShellParse, ShellWord } from './bash-parse.ts'

/** Claude Code 内置只读集（不含 git；git 只放下面的只读子命令）。 */
export const READ_ONLY_COMMANDS = ['ls', 'cat', 'echo', 'pwd', 'head', 'tail', 'grep', 'find', 'wc', 'which', 'diff', 'stat', 'du', 'cd'] as const
/** git 的只读子命令；`branch` 只放列出形式。 */
export const READ_ONLY_GIT_SUBCOMMANDS = ['status', 'log', 'diff', 'show', 'branch'] as const
/** `git branch` 的列出形式只允许这些参数。 */
export const GIT_BRANCH_LIST_FLAGS = ['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--list', '-l', '--show-current', '--no-color', '--color'] as const
/** git 只读子命令里会写文件或执行外部程序的参数前缀。 */
export const GIT_UNSAFE_FLAG_PREFIXES = ['--output', '--ext-diff', '--textconv'] as const
/** `find` 的写动作：带上即不按只读放行。 */
export const FIND_WRITE_ACTIONS = ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'] as const
/** 改写即令只读包失效的特殊变量（例外清单）。 */
export const SPECIAL_VARIABLES: readonly string[] = [
  'PATH', 'IFS', 'CDPATH', 'ENV', 'BASH_ENV', 'PS4', 'PROMPT_COMMAND', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_EXEC_PATH', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'HOME', 'SHELLOPTS', 'BASHOPTS',
]
/** 预置只读包作为依据时的引用值（`basis.rule_ids` 里与规则 id 并列）。 */
export const PRESET_READ_ONLY_REF = 'preset:read_only'

const READ_ONLY_SET = new Set<string>(READ_ONLY_COMMANDS)
const GIT_READ_ONLY_SET = new Set<string>(READ_ONLY_GIT_SUBCOMMANDS)
const BRANCH_FLAG_SET = new Set<string>(GIT_BRANCH_LIST_FLAGS)
const FIND_WRITE_SET = new Set<string>(FIND_WRITE_ACTIONS)
const SPECIAL_SET = new Set(SPECIAL_VARIABLES)
const DECLARATION_COMMANDS = new Set(['export', 'declare', 'typeset', 'readonly', 'local', 'unset', 'set'])

function assignedName(text: string): string {
  const eq = text.indexOf('=')
  return (eq === -1 ? text : text.slice(0, eq)).replace(/\+$/, '')
}

/** 命令是否改写特殊变量：赋值前缀、`export PATH=…` 一类声明、`unset IFS`、`set -o …`。 */
function modifiesSpecialVariable(cmd: ShellCommand): boolean {
  if (cmd.assignments.some(a => SPECIAL_SET.has(assignedName(a.text)))) return true
  const [head, ...rest] = stripWrappers(cmd.words)
  if (head === undefined || !DECLARATION_COMMANDS.has(head.text)) return false
  return head.text === 'set' ? rest.some(w => w.text === '-o' || w.text === '+o') : rest.some(w => SPECIAL_SET.has(assignedName(w.text)))
}

/** `cd` 是否离开当前目录（`cd .` 不算）。 */
function cdMovesAway(words: readonly ShellWord[]): boolean {
  return words[0]?.text === 'cd' && !(words.length === 2 && (words[1]?.text === '.' || words[1]?.text === './'))
}

function isReadOnlyGit(words: readonly ShellWord[], cdBefore: boolean): boolean {
  const sub = words[1]
  if (cdBefore || sub === undefined || !GIT_READ_ONLY_SET.has(sub.text) || sub.quoted) return false
  const args = words.slice(2)
  if (args.some(w => w.glob || GIT_UNSAFE_FLAG_PREFIXES.some(p => w.text.startsWith(p)))) return false
  return sub.text !== 'branch' || args.every(w => BRANCH_FLAG_SET.has(w.text))
}

function isReadOnlyCommand(words: readonly ShellWord[], cdBefore: boolean): boolean {
  const name = words[0]?.text ?? ''
  if (name === 'git') return isReadOnlyGit(words, cdBefore)
  if (!READ_ONLY_SET.has(name)) return false
  if (name === 'find') return !words.some(w => w.glob || FIND_WRITE_SET.has(w.text))
  return true
}

/** 逐条命令判断预置只读包是否覆盖（与 `parsed.commands` 一一对应）。 */
export function presetCoverage(parsed: Extract<ShellParse, { ok: true }>): boolean[] {
  const tampered = parsed.commands.some(modifiesSpecialVariable)
  let cdBefore = false
  return parsed.commands.map(cmd => {
    const words = allowView(cmd)
    const covered = !tampered && words !== undefined && isReadOnlyCommand(words, cdBefore)
    if (cdMovesAway(stripWrappers(cmd.words))) cdBefore = true
    return covered
  })
}

// —— 默认红线 ——（记录类型、id 与 `DEFAULT_RED_LINES` 统一在 `approval-tier.ts`，这里只放内置判定）

/** 带一个参数的 git 全局选项。 */
const GIT_GLOBAL_WITH_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])

function isForcePushWords(words: readonly ShellWord[]): boolean {
  if (words[0]?.text.split('/').pop() !== 'git') return false
  let k = 1
  while (words[k]?.text.startsWith('-')) k += GIT_GLOBAL_WITH_ARG.has((words[k] as ShellWord).text) ? 2 : 1
  if (words[k]?.text !== 'push') return false
  return words.slice(k + 1).some(w => {
    const t = w.text
    if (t === '--force' || t === '-f' || t.startsWith('--force-with-lease')) return true
    if (/^-[A-Za-z]+$/.test(t)) return t.includes('f')
    return !t.startsWith('-') && t.startsWith('+')
  })
}

/** 内置红线「强推远端」：`--force` / `-f` / `--force-with-lease` 或 `+` 开头的 refspec，参数顺序与 git 全局选项不限。 */
export function isForcePush(cmd: ShellCommand): boolean {
  return denyViews(cmd).some(isForcePushWords)
}
