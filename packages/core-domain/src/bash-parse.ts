/**
 * F018 T009 — Bash 命令的最小结构解析（spec FR-004；R-007 §2.2；design §5.1、§5.7）。
 *
 * 只为审批判定服务，不是完整的 shell 解析器：
 * - 拆段：`&&` `||` `;` `|` `|&` `&` 与换行；`$()`、反引号、进程替换、子 shell、`{ }`、`if` / `for` / `while` /
 *   `until` 的体内命令一并展平进 `commands`（`nested = true`），红线（deny / ask 语义）据此深入匹配。
 * - 重定向目标按读 / 写收集进 `redirects`；heredoc / herestring / fd 复制无文件目标。
 * - **偏保守**：解析不了的结构（`case`、`[[ ]]`、`(( ))`、函数定义、`;;`、含命令替换的 `${…}` 等）一律判不可解析，
 *   调用方据此不命中 allow（R-007 §2.2 第 2 条）。词法层见 `bash-lexer.ts`。
 */
import { META, ShellFail, ShellLexer, type ShellParseFailure, type ShellWord } from './bash-lexer.ts'

export type { ShellParseFailure, ShellWord } from './bash-lexer.ts'

/** 超过此长度一律不可解析（R-007 §2.2 第 2 条：超过 10,000 字符一律提示）。 */
export const MAX_SHELL_COMMAND_LENGTH = 10_000

/** 命令之后的连接符（本层）；`end` = 本层最后一条。 */
export type ShellJoiner = '&&' | '||' | ';' | '|' | '|&' | '&' | '\n' | 'end'

export interface ShellCommand {
  /** 命令前的 `NAME=value` 赋值。 */
  readonly assignments: readonly ShellWord[]
  readonly words: readonly ShellWord[]
  /** 位于 `$()`、反引号、进程替换、子 shell、`{ }` 或控制流内。 */
  readonly nested: boolean
  readonly joiner: ShellJoiner
}

export interface ShellRedirect {
  readonly mode: 'read' | 'write'
  /** 原样的运算符（含 fd 前缀，如 `2>`）。 */
  readonly op: string
  readonly target: ShellWord
}

export type ShellParse =
  | { readonly ok: true; readonly commands: readonly ShellCommand[]; readonly redirects: readonly ShellRedirect[] }
  | { readonly ok: false; readonly reason: ShellParseFailure }

type MutableCommand = { -readonly [K in keyof ShellCommand]: ShellCommand[K] }

const UNSUPPORTED_KEYWORDS = new Set(['case', 'esac', 'function', 'coproc', '[[', ']]', 'in', ';;'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
const MAX_DEPTH = 16

/** 控制流关键字的状态转移：`关键字 栈顶` → 新栈顶（`null` = 出栈）。用 Map 而非对象字面量：键里有 `then`。 */
const KEYWORD_TRANSITIONS = new Map<string, string | null>([
  ['then if', 'then'],
  ['elif then', 'if'],
  ['else then', 'else'],
  ['fi then', null],
  ['fi else', null],
  ['do loop', 'do'],
  ['done do', null],
  ['} {', null],
])
const TRANSITION_KEYWORDS = new Set([...KEYWORD_TRANSITIONS.keys()].map(k => k.split(' ')[0] as string))

class Parser extends ShellLexer {
  readonly commands: MutableCommand[] = []
  readonly redirects: ShellRedirect[] = []
  private readonly heredocs: { delim: string; strip: boolean; expand: boolean }[] = []
  private level = 0
  private readonly depth: number

  constructor(src: string, depth: number) {
    super(src)
    this.depth = depth
  }

  run(): void {
    this.sequence(false, false)
    if (this.heredocs.length > 0) throw new ShellFail('unterminated')
  }

  private newline(): void {
    this.i++
    for (const h of this.heredocs.splice(0)) {
      for (;;) {
        if (this.i >= this.src.length) throw new ShellFail('unterminated')
        const end = this.src.indexOf('\n', this.i)
        const stop = end === -1 ? this.src.length : end
        const line = this.src.slice(this.i, stop)
        this.i = end === -1 ? stop : stop + 1
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break
        if (h.expand && /\$\(|`/.test(line)) throw new ShellFail('unsupported')
      }
    }
  }

  /** 一层命令序列；`closer` 为真时以 `)` 结束（`$()`、子 shell、进程替换）。 */
  sequence(nested: boolean, closer: boolean): void {
    const stack: string[] = []
    let needItem = false
    for (;;) {
      this.skipBlanks()
      while (this.peek() === '\n') {
        this.newline()
        this.skipBlanks()
      }
      const c = this.peek()
      if (c === undefined || c === ')') {
        if (needItem) throw new ShellFail('dangling_operator')
        if (stack.length > 0 || (c === undefined) === closer) throw new ShellFail(c === undefined ? 'unterminated' : 'unsupported')
        if (c === ')') this.i++
        return
      }
      if (c === ';' || (c === '&' && this.peek(1) !== '>') || c === '|') throw new ShellFail(this.src.startsWith(';;', this.i) ? 'unsupported' : 'dangling_operator')
      const word = this.peekBareWord()
      if (word !== undefined && this.keyword(word, stack, needItem)) continue
      const index = this.item(nested || stack.length > 0, word)
      needItem = false
      for (this.skipBlanks(); this.atRedirect(); this.skipBlanks()) this.redirect()
      const op = this.operator()
      if (op === undefined) continue
      if (index !== undefined) (this.commands[index] as MutableCommand).joiner = op
      needItem = op === '&&' || op === '||' || op === '|' || op === '|&'
    }
  }

  /** 处理控制流关键字；返回 true 表示已消费、回到命令位置。 */
  private keyword(word: string, stack: string[], needItem: boolean): boolean {
    if (UNSUPPORTED_KEYWORDS.has(word)) throw new ShellFail('unsupported')
    if (word === 'if' || word === 'while' || word === 'until' || word === '{' || word === '!') {
      this.i += word.length
      if (word !== '!') stack.push(word === 'if' || word === '{' ? word : 'loop')
      return true
    }
    if (word === 'for' || word === 'select') {
      this.i += word.length
      this.forHeader()
      stack.push('loop')
      return true
    }
    if (!TRANSITION_KEYWORDS.has(word)) return false
    const next = KEYWORD_TRANSITIONS.get(`${word} ${stack[stack.length - 1] ?? ''}`)
    if (next === undefined || (needItem && next === null)) throw new ShellFail(needItem ? 'dangling_operator' : 'unsupported')
    this.i += word.length
    if (next === null) {
      stack.pop()
      return false
    }
    stack[stack.length - 1] = next
    return true
  }

  /** `for name [in words]` 头部：只读走词（其中的命令替换照常展平），不当命令。 */
  private forHeader(): void {
    for (;;) {
      this.skipBlanks()
      const c = this.peek()
      if (c === ';') {
        this.i++
        return
      }
      if (c === '\n') return this.newline()
      if (this.peekBareWord() === 'do') return
      if (c === undefined || META.has(c)) throw new ShellFail(c === undefined ? 'unterminated' : 'unsupported')
      this.word()
    }
  }

  /** 命令位置上的一项：子 shell、闭合关键字之后的空项或简单命令；返回本层简单命令的下标。 */
  private item(nested: boolean, bare: string | undefined): number | undefined {
    const c = this.peek()
    if (c === '(') {
      if (this.peek(1) === '(') throw new ShellFail('unsupported')
      this.i++
      this.nestedSequence()
      return undefined
    }
    if (bare !== undefined && TRANSITION_KEYWORDS.has(bare)) return undefined // 刚出栈的 fi / done / }
    const assignments: ShellWord[] = []
    const words: ShellWord[] = []
    for (;;) {
      this.skipBlanks()
      const ch = this.peek()
      if (ch === undefined || ch === '\n' || ch === ';' || ch === '|' || ch === ')' || (ch === '&' && this.peek(1) !== '>')) break
      if (this.atRedirect()) {
        this.redirect()
        continue
      }
      if (ch === '(') throw new ShellFail('unsupported')
      const at = this.i
      const w = this.word()
      if (words.length === 0 && ASSIGNMENT.test(this.src.slice(at, at + 256))) assignments.push(w)
      else words.push(w)
    }
    if (words.length === 0 && assignments.length === 0) return undefined
    this.commands.push({ assignments, words, nested, joiner: 'end' })
    return this.commands.length - 1
  }

  private operator(): ShellJoiner | undefined {
    const c = this.peek()
    if (c === undefined || c === ')') return undefined
    const two = this.src.slice(this.i, this.i + 2)
    if (two === '&&' || two === '||' || two === '|&') {
      this.i += 2
      return two
    }
    if (two === ';;') throw new ShellFail('unsupported')
    if (c === '\n') {
      this.newline()
      return '\n'
    }
    if (c === ';' || c === '&' || c === '|') {
      this.i++
      return c
    }
    throw new ShellFail('unsupported')
  }

  private atRedirect(): boolean {
    let j = this.i
    while (/[0-9]/.test(this.src[j] ?? '')) j++
    const c = this.src[j]
    if (c === '&') return j === this.i && this.src[j + 1] === '>'
    return (c === '<' || c === '>') && this.src[j + 1] !== '('
  }

  private redirect(): void {
    const m = /^([0-9]*)(&>>|&>|>>|>\||>&|<<<|<<-|<<|<&|<>|>|<)/.exec(this.src.slice(this.i))
    if (m === null) throw new ShellFail('unsupported')
    this.i += m[0].length
    const op = m[2] as string
    this.skipBlanks()
    const c = this.peek()
    if (c === undefined || META.has(c)) throw new ShellFail(c === undefined ? 'dangling_operator' : 'unsupported')
    const target = this.word()
    if ((op === '>&' || op === '<&') && /^([0-9]+|-)$/.test(target.text)) return
    if (op === '<<<') return
    if (op === '<<' || op === '<<-') {
      this.heredocs.push({ delim: target.text, strip: op === '<<-', expand: !target.quoted })
      return
    }
    const mode = op.startsWith('<') && op !== '<>' ? 'read' : 'write'
    this.redirects.push({ mode, op: m[0], target })
  }

  protected nestedSequence(): void {
    if (++this.level > MAX_DEPTH) throw new ShellFail('unsupported')
    this.sequence(true, true)
    this.level--
  }

  protected nestedSource(inner: string): void {
    if (this.depth >= MAX_DEPTH) throw new ShellFail('unsupported')
    const sub = new Parser(inner, this.depth + 1)
    sub.run()
    for (const cmd of sub.commands) this.commands.push({ ...cmd, nested: true })
    this.redirects.push(...sub.redirects)
  }
}

/** 解析一条命令；失败时给出原因，调用方据此不命中 allow。 */
export function parseShell(source: string): ShellParse {
  if (source.length > MAX_SHELL_COMMAND_LENGTH) return { ok: false, reason: 'too_long' }
  const parser = new Parser(source, 0)
  try {
    parser.run()
  } catch (e) {
    if (e instanceof ShellFail) return { ok: false, reason: e.reason }
    throw e
  }
  if (parser.commands.length === 0 && parser.redirects.length === 0) return { ok: false, reason: 'empty' }
  return { ok: true, commands: parser.commands, redirects: parser.redirects }
}
