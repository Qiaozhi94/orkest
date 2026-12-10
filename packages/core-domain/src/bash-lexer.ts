/**
 * F018 T009 — Bash 词法层：读词、引号、扩展与命令替换（`bash-parse.ts` 的基类）。
 *
 * 词的值去引号；运行时才定值的部分（变量、命令替换、算术、`$'…'`）保留原文并打标记，调用方据此判「无法确定」。
 * 命令替换（`$()`、反引号、进程替换）不在本层解析，交给子类的 `nestedSequence` / `nestedSource` 递归展平。
 * 解析不了的形态（含命令替换的 `${…}` / `$((…))` 等）抛 `ShellFail`，整条命令判不可解析（偏保守）。
 */

export interface ShellWord {
  /** 去引号后的值；运行时才定值的部分保留原文（如 `$HOME`、`$(date)`）。 */
  readonly text: string
  /** 含变量、命令替换、算术、`$'…'` 等运行时才定值的部分。 */
  readonly expansion: boolean
  /** 含命令替换（`$()`、反引号、进程替换）。 */
  readonly substitution: boolean
  /** 含未加引号的通配（`*` `?` `[…]`）或花括号展开。 */
  readonly glob: boolean
  /** 以未加引号的 `~` 开头。 */
  readonly tilde: boolean
  /** 任一部分带引号或转义。 */
  readonly quoted: boolean
}

export type ShellParseFailure = 'empty' | 'too_long' | 'unterminated' | 'dangling_operator' | 'unsupported'

/** 解析失败（内部用；`parseShell` 把它转成 `{ ok: false, reason }`）。 */
export class ShellFail extends Error {
  readonly reason: ShellParseFailure

  constructor(reason: ShellParseFailure) {
    super(reason)
    this.reason = reason
  }
}

export const META = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>'])
const WORD_BREAK = new Set([...META, "'", '"', '`', '$', '\\'])
const GLOB = /[*?]|\[.*\]|\{[^{}]*(,|\.\.)[^{}]*\}/

type WordState = { text: string; expansion: boolean; substitution: boolean; quoted: boolean }

export abstract class ShellLexer {
  i = 0
  protected readonly src: string

  constructor(src: string) {
    this.src = src
  }

  /** 解析到配对的 `)` 为止的一层嵌套序列（`$(`、`<(` 已消费）。 */
  protected abstract nestedSequence(): void
  /** 递归解析反引号里的一段独立源码，并把其中命令以嵌套形式并入。 */
  protected abstract nestedSource(inner: string): void

  protected peek(offset = 0): string | undefined {
    return this.src[this.i + offset]
  }

  protected skipBlanks(): void {
    for (;;) {
      const c = this.peek()
      if (c === ' ' || c === '\t') this.i++
      else if (c === '\\' && this.peek(1) === '\n') this.i += 2
      else if (c === '#') while (this.i < this.src.length && this.peek() !== '\n') this.i++
      else return
    }
  }

  /** 不消费地看一眼下一个裸词（不含引号 / 扩展），用于识别关键字。 */
  protected peekBareWord(): string | undefined {
    let j = this.i
    while (j < this.src.length && !WORD_BREAK.has(this.src[j] as string)) j++
    if (j === this.i) return undefined
    return j === this.src.length || META.has(this.src[j] as string) ? this.src.slice(this.i, j) : undefined
  }

  /** 读一个词；其中的命令替换经子类递归展平。 */
  protected word(): ShellWord {
    const start = this.i
    const w: WordState = { text: '', expansion: false, substitution: false, quoted: false }
    let bare = ''
    for (;;) {
      const c = this.peek()
      if (c === undefined) break
      if ((c === '<' || c === '>') && this.peek(1) === '(') {
        const from = this.i
        this.i += 2
        this.nestedSequence()
        w.text += this.src.slice(from, this.i)
        w.expansion = w.substitution = true
        continue
      }
      if (META.has(c)) break
      if (c === '\\') {
        if (this.peek(1) !== '\n') w.text += this.peek(1) ?? ''
        w.quoted = true
        this.i += 2
      } else if (c === "'") {
        const end = this.src.indexOf("'", this.i + 1)
        if (end === -1) throw new ShellFail('unterminated')
        w.text += this.src.slice(this.i + 1, end)
        w.quoted = true
        this.i = end + 1
      } else if (c === '"') {
        w.quoted = true
        this.doubleQuoted(w)
      } else if (c === '`' || c === '$') {
        this.expansion(w, false)
      } else {
        w.text += c
        bare += c
        this.i++
      }
    }
    if (this.i === start) throw new ShellFail('unsupported')
    return { ...w, glob: GLOB.test(bare), tilde: this.src[start] === '~' }
  }

  private doubleQuoted(w: WordState): void {
    this.i++
    for (;;) {
      const c = this.peek()
      if (c === undefined) throw new ShellFail('unterminated')
      if (c === '"') {
        this.i++
        return
      }
      if (c === '\\' && '$`"\\\n'.includes(this.peek(1) ?? 'x')) {
        if (this.peek(1) !== '\n') w.text += this.peek(1)
        this.i += 2
      } else if (c === '`' || c === '$') {
        this.expansion(w, true)
      } else {
        w.text += c
        this.i++
      }
    }
  }

  /** `$…` 与反引号：命令替换递归解析，其余扩展只做标记；结果原文追加进词。 */
  private expansion(w: WordState, inDouble: boolean): void {
    const start = this.i
    const n = this.peek(1)
    if (this.peek() === '`') {
      this.backtick()
      w.substitution = true
    } else if (n === '(' && this.peek(2) === '(') {
      this.balanced('(', ')', 2)
    } else if (n === '(') {
      this.i += 2
      this.nestedSequence()
      w.substitution = true
    } else if (n === '{') {
      this.balanced('{', '}', 1)
    } else if (n === "'" && !inDouble) {
      const m = /^\$'(?:[^'\\]|\\[\s\S])*'/.exec(this.src.slice(this.i))
      if (m === null) throw new ShellFail('unterminated')
      this.i += m[0].length
    } else if (n === '"' && !inDouble) {
      this.i++
      return
    } else if (n !== undefined && /[A-Za-z_]/.test(n)) {
      this.i += 1 + (/^[A-Za-z0-9_]+/.exec(this.src.slice(this.i + 1))?.[0].length ?? 0)
    } else if (n !== undefined && /[0-9?#@*$!-]/.test(n)) {
      this.i += 2
    } else {
      w.text += '$'
      this.i++
      return
    }
    w.text += this.src.slice(start, this.i)
    w.expansion = true
  }

  /** `$((…))` / `${…}`：只找配对的结尾；内含命令替换按不可解析（保守）。 */
  private balanced(open: string, close: string, width: number): void {
    let depth = 0
    for (let j = this.i + 1; j < this.src.length; j++) {
      const c = this.src[j]
      if (c === '`' || (c === '$' && this.src[j + 1] === '(')) throw new ShellFail('unsupported')
      if (c === open) depth++
      else if (c === close && --depth === 0 && this.src.slice(j - width + 1, j + 1) === close.repeat(width)) {
        this.i = j + 1
        return
      }
    }
    throw new ShellFail('unterminated')
  }

  private backtick(): void {
    let j = this.i + 1
    let inner = ''
    for (;;) {
      const c = this.src[j]
      if (c === undefined) throw new ShellFail('unterminated')
      if (c === '`') break
      if (c === '\\' && '`\\$'.includes(this.src[j + 1] ?? 'x')) {
        inner += this.src[j + 1]
        j += 2
      } else {
        inner += c
        j++
      }
    }
    this.i = j + 1
    this.nestedSource(inner)
  }
}
