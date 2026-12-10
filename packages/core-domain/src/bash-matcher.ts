/**
 * F018 T009 — Bash 规则匹配（spec FR-004；R-007 §2.2，照搬 Claude Code 的公开语义；design §5.1）。
 *
 * - allow：**每段**（含 `$()`、子 shell、控制流体内的命令）都须命中；只越过已知安全的环境变量前缀；
 *   exec 包装器与带 `-exec` / `-delete` 的 `find` 只认整串精确规则；无法解析即不命中。
 * - deny / ask（红线）：**任一段**命中即算命中；越过任何赋值，并穿过 `sudo` / exec 包装器 / `find -exec` 再试；
 *   `sh -c` / `bash -lc` 一类的脚本另由 `bash-script.ts` 展开后逐段匹配（便捷入口 `bashDenyMatches` 也在那里）。
 * - 通配：`*` 匹配任意字符；末尾 ` *`（或旧写法 `:*`）也匹配裸命令，`ls *` 不匹配 `lsof`；无 `*` 即整串精确。
 *
 * 规则不是安全边界（第 9 条）：`/bin/rm`、`git -C . push` 这类变体不被同名规则覆盖；allow 也不深入 `sh -c '…'`。
 */
import { parseShell, type ShellCommand, type ShellParse, type ShellWord } from './bash-parse.ts'

/** 匹配前剥离的固定包装器（第 3 条）。`xargs` 只在无参数时剥离，`command` 带 `-v` / `-V` 时不剥离。 */
export const STRIPPED_WRAPPERS = ['timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'noglob', 'xargs'] as const
/** exec 包装器：不按前缀放行，只能用整串精确规则（第 4 条）。 */
export const EXEC_WRAPPERS = ['watch', 'setsid', 'ionice', 'flock'] as const
/** `find` 的这些动作让它不按前缀放行（第 4 条）。 */
export const FIND_EXEC_ACTIONS = ['-exec', '-execdir', '-ok', '-okdir', '-delete'] as const
/** allow 侧可越过的已知安全环境变量前缀（第 3 条）；不含任何能改变执行路径的变量（PATH、NODE_OPTIONS、GOFLAGS…）。 */
export const SAFE_ENV_VARS: readonly string[] = [
  'NODE_ENV', 'CI', 'DEBUG', 'NO_COLOR', 'FORCE_COLOR', 'TERM', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'RUST_BACKTRACE', 'RUST_LOG', 'GOOS', 'GOARCH', 'CGO_ENABLED', 'PYTHONUNBUFFERED', 'PYTHONDONTWRITEBYTECODE', 'COLUMNS', 'LINES',
]
/**
 * deny 侧额外穿过的前缀命令：命令本身之后的任一段都可能是被执行的命令。含全部固定包装器（F018-CODE-003）——
 * 包装器带了解析不出的选项时 `stripWrappers` 会停住，红线仍要穿过它逐段再试，不能因为选项陌生就漏判。
 */
const DENY_PASS_THROUGH = new Set<string>([...EXEC_WRAPPERS, ...STRIPPED_WRAPPERS, 'sudo', 'doas', 'env', 'exec', 'find', 'chroot'])
const EXEC_WRAPPER_SET = new Set<string>(EXEC_WRAPPERS)
const FIND_EXEC_SET = new Set<string>(FIND_EXEC_ACTIONS)
const SAFE_ENV_SET = new Set(SAFE_ENV_VARS)
/** 写重定向里不算文件目标的设备。 */
const BENIGN_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty'])

export function isLiteralWord(w: ShellWord | undefined): w is ShellWord {
  return w !== undefined && !w.expansion && !w.glob && !w.tilde
}

function isFlag(w: ShellWord | undefined): boolean {
  return w !== undefined && w.text.length > 1 && w.text.startsWith('-')
}

/**
 * 一个包装器的选项语法（F018-CODE-003）：哪些短 / 长选项带参数、哪些不带。带参的长选项可写 `--signal TERM` 或
 * `--signal=TERM`，带参的短选项可写 `-s TERM` 或粘连的 `-sTERM`；`numeric` 允许 `nice -5` 这种数字短选项。
 */
interface OptionSpec {
  readonly shortArg?: string
  readonly shortFlag?: string
  readonly longArg?: readonly string[]
  readonly longFlag?: readonly string[]
  readonly numeric?: boolean
}

/** 按选项语法跳过开头的选项；遇到表外选项返回 undefined（不确定的包装形态不剥离，保守）。 */
function skipOptions(words: readonly ShellWord[], spec: OptionSpec = {}): readonly ShellWord[] | undefined {
  let k = 0
  while (isFlag(words[k])) {
    const t = (words[k] as ShellWord).text
    if (t === '--') return words.slice(k + 1)
    if (t.startsWith('--')) {
      const eq = t.indexOf('=')
      const name = eq === -1 ? t : t.slice(0, eq)
      if (spec.longArg?.includes(name) === true) k += eq === -1 ? 2 : 1
      else if (spec.longFlag?.includes(name) === true && eq === -1) k += 1
      else return undefined
      continue
    }
    const c = t[1] as string
    if (spec.shortArg?.includes(c) === true) k += t.length > 2 ? 1 : 2
    else if (spec.shortFlag !== undefined && t.slice(1).split('').every(ch => spec.shortFlag?.includes(ch) === true)) k += 1
    else if (spec.numeric === true && /^-\d+$/.test(t)) k += 1
    else return undefined
  }
  return words.slice(k)
}

const TIMEOUT_OPTIONS: OptionSpec = { shortArg: 'sk', shortFlag: 'v', longArg: ['--signal', '--kill-after'], longFlag: ['--preserve-status', '--foreground', '--verbose'] }
const NICE_OPTIONS: OptionSpec = { shortArg: 'n', longArg: ['--adjustment'], numeric: true }
const STDBUF_OPTIONS: OptionSpec = { shortArg: 'ioe', longArg: ['--input', '--output', '--error'] }
const TIME_OPTIONS: OptionSpec = { shortArg: 'fo', shortFlag: 'pav', longArg: ['--format', '--output'], longFlag: ['--portability', '--append', '--verbose'] }

function stripOnce(words: readonly ShellWord[]): readonly ShellWord[] | undefined {
  const [head, ...rest] = words
  if (!isLiteralWord(head)) return undefined
  switch (head.text) {
    case 'nohup':
    case 'builtin':
    case 'noglob':
      return rest
    case 'time':
      return skipOptions(rest, TIME_OPTIONS)
    case 'command':
      return skipOptions(rest, { shortFlag: 'p' })
    case 'nice':
      return skipOptions(rest, NICE_OPTIONS)
    case 'stdbuf':
      return skipOptions(rest, STDBUF_OPTIONS)
    case 'timeout': {
      // 选项之后先是时长，再是命令；时长缺失或不是字面值时不剥离
      const after = skipOptions(rest, TIMEOUT_OPTIONS)
      return after !== undefined && isLiteralWord(after[0]) && !isFlag(after[0]) ? after.slice(1) : undefined
    }
    case 'xargs':
      return rest[0] !== undefined && !isFlag(rest[0]) ? rest : undefined
    default:
      return undefined
  }
}

/** 反复剥离固定包装器（`nohup timeout 5 nice npm test` → `npm test`）。 */
export function stripWrappers(words: readonly ShellWord[]): readonly ShellWord[] {
  let current = words
  for (let n = 0; n < 32; n++) {
    const next = stripOnce(current)
    if (next === undefined) return current
    current = next
  }
  return current
}

/** allow 侧的可匹配形态：赋值前缀须全是已知安全变量且值不含扩展，命令名须是字面值；否则不可放行（undefined）。 */
export function allowView(cmd: ShellCommand): readonly ShellWord[] | undefined {
  for (const a of cmd.assignments) {
    const name = a.text.slice(0, a.text.indexOf('=')).replace(/\+$/, '')
    if (!SAFE_ENV_SET.has(name) || a.expansion) return undefined
  }
  const words = stripWrappers(cmd.words)
  return isLiteralWord(words[0]) ? words : undefined
}

/** deny 侧的候选形态：剥离包装器（越过任何赋值），再穿过 sudo / exec 包装器 / find -exec 逐个尝试。 */
export function denyViews(cmd: ShellCommand): readonly (readonly ShellWord[])[] {
  const words = stripWrappers(cmd.words)
  if (words.length === 0) return []
  const views: (readonly ShellWord[])[] = [words]
  if (DENY_PASS_THROUGH.has(words[0]?.text ?? '')) {
    for (let k = 1; k < words.length; k++) {
      const w = words[k]
      if (isLiteralWord(w) && !isFlag(w) && !w.text.includes('=')) views.push(stripWrappers(words.slice(k)))
    }
  }
  return views
}

export function commandText(words: readonly ShellWord[]): string {
  return words.map(w => w.text).join(' ')
}

/** exec 包装器与带 `-exec` / `-delete` 的 `find` 只认整串精确规则（第 4 条）。 */
export function requiresExactRule(words: readonly ShellWord[]): boolean {
  const name = words[0]?.text ?? ''
  return EXEC_WRAPPER_SET.has(name) || (name === 'find' && words.some(w => FIND_EXEC_SET.has(w.text)))
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

/** 一条规则文本是否匹配命令文本（第 5 条）。 */
export function matchesBashPattern(text: string, pattern: string): boolean {
  let p = pattern.trim()
  if (p === '*') return true
  if (p.endsWith(':*')) p = `${p.slice(0, -2)} *`
  let tail = ''
  if (p.endsWith(' *')) {
    p = p.slice(0, -2)
    tail = '(?: [\\s\\S]*)?'
  }
  const body = p.split('*').map(escapeRegExp).join('[\\s\\S]*')
  return new RegExp(`^${body}${tail}$`).test(text)
}

/** allow 规则是否覆盖一条命令。 */
export function allowPatternMatches(cmd: ShellCommand, pattern: string): boolean {
  const words = allowView(cmd)
  if (words === undefined) return false
  const text = commandText(words)
  if (requiresExactRule(words)) return !pattern.includes('*') && pattern.trim() === text
  return matchesBashPattern(text, pattern)
}

/** deny / ask 规则（红线）是否命中一条命令。 */
export function denyPatternMatches(cmd: ShellCommand, pattern: string): boolean {
  return denyViews(cmd).some(view => matchesBashPattern(commandText(view), pattern))
}

/** 便捷入口：命令的每段都被某条 allow 规则覆盖；无法解析不命中。 */
export function bashAllowMatches(command: string, patterns: readonly string[]): boolean {
  const parsed = parseShell(command)
  return parsed.ok && parsed.commands.length > 0 && parsed.commands.every(c => patterns.some(p => allowPatternMatches(c, p)))
}

export interface RedirectTargets {
  readonly reads: readonly ShellWord[]
  readonly writes: readonly ShellWord[]
}

/** 重定向目标按读 / 写分离（第 6 条）：`/dev/null` 等设备不算；`tee` 的文件参数算写。 */
export function redirectTargetsOf(parsed: Extract<ShellParse, { ok: true }>): RedirectTargets {
  const benign = (w: ShellWord) => !w.expansion && BENIGN_TARGETS.has(w.text)
  const reads = parsed.redirects.filter(r => r.mode === 'read' && !benign(r.target)).map(r => r.target)
  const writes = parsed.redirects.filter(r => r.mode === 'write' && !benign(r.target)).map(r => r.target)
  for (const cmd of parsed.commands) {
    const words = stripWrappers(cmd.words)
    if (words[0]?.text === 'tee') writes.push(...words.slice(1).filter(w => !isFlag(w) && !benign(w)))
  }
  return { reads, writes }
}
