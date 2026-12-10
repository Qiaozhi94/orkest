/**
 * F016 命令核对的引号等价（T032 真实环境暴露）：Codex 日志里的命令原文是它解析后**重新加引号**的串（清单 `"…"`、日志 `'…'`），
 * 原文比对会把跑过的命令判成「没跑」。在原文相等之外，再认「按 POSIX 引号规则切出的参数完全相同」——只在切词无歧义时：
 * - 双引号里出现 `$`、反引号、`\`、`!`（会展开或转义）、引号外出现 `\` 或换行、引号不配对 → 不可判定（`undefined`），不参与等价；
 * - 引号外的 shell 元字符带标记，与加了引号的同一字符不相等（`a*b` ≠ `'a*b'`、`$X` ≠ `'$X'`）。
 */
const META = new Set(['$', '`', '*', '?', '[', ']', '~', '|', '&', ';', '<', '>', '(', ')', '{', '}', '#', '!'])
const UNSAFE_IN_DOUBLE = new Set(['$', '`', '\\', '!'])
/** 引号外元字符的标记（不会出现在命令文本里的控制字符）。 */
const MARK = '\u0001'

/** 按 POSIX 引号规则切词；不可判定时返回 `undefined`。 */
export function shellWords(command: string): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  let i = 0
  while (i < command.length) {
    const ch = command[i] as string
    // 引号外的换行是命令分隔符（`make check⏎FOO=1` 是两条命令），不当空白——不可判定（F016-CODE-015）。
    if (ch === '\n' || ch === '\r') return undefined
    if (/\s/u.test(ch)) { if (word !== undefined) words.push(word); word = undefined; i++; continue }
    if (ch === "'") {
      const end = command.indexOf("'", i + 1)
      if (end === -1) return undefined
      word = (word ?? '') + command.slice(i + 1, end)
      i = end + 1
      continue
    }
    if (ch === '"') {
      const end = command.indexOf('"', i + 1)
      if (end === -1) return undefined
      const inner = command.slice(i + 1, end)
      if ([...inner].some(c => UNSAFE_IN_DOUBLE.has(c))) return undefined
      word = (word ?? '') + inner
      i = end + 1
      continue
    }
    if (ch === '\\') return undefined
    word = (word ?? '') + (META.has(ch) ? MARK + ch : ch)
    i++
  }
  if (word !== undefined) words.push(word)
  return words
}

/** 两条命令切出的参数完全相同（任一不可判定即不等价）。 */
export function sameShellCommand(a: string, b: string): boolean {
  const x = shellWords(a)
  const y = shellWords(b)
  return x !== undefined && y !== undefined && x.length === y.length && x.every((w, i) => w === y[i])
}
