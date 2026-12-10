/**
 * 最小 JSONC 解析：去掉 `//` 与 `/* *\/` 注释和尾随逗号（字符串内原样保留）后交给 `JSON.parse`。
 * OpenCode 配置文件是 JSONC；解析不了就抛——调用方按 fail closed 处理（F040 design §4「插件判定」）。
 */

/**
 * @param text - JSONC 文本。
 * @throws SyntaxError 去注释后仍不是合法 JSON，或注释未闭合。
 */
export function parseJsonc(text: string): unknown {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i] as string
    const next = text[i + 1]
    if (ch === '"') {
      const end = stringEnd(text, i)
      out += text.slice(i, end)
      i = end
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1
    } else if (ch === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2)
      if (close < 0) throw new SyntaxError('块注释没有闭合')
      i = close + 2
    } else if (ch === ',' && closesNext(text, i + 1)) {
      i += 1
    } else {
      out += ch
      i += 1
    }
  }
  return JSON.parse(out)
}

/** 逗号之后（跳过空白与注释）紧跟 `}` / `]`：尾随逗号。 */
function closesNext(text: string, from: number): boolean {
  let i = from
  while (i < text.length) {
    const ch = text[i] as string
    if (/\s/u.test(ch)) i += 1
    else if (ch === '/' && text[i + 1] === '/') while (i < text.length && text[i] !== '\n') i += 1
    else if (ch === '/' && text[i + 1] === '*') i = text.indexOf('*/', i + 2) < 0 ? text.length : text.indexOf('*/', i + 2) + 2
    else return ch === '}' || ch === ']'
  }
  return false
}

/** 从 `start`（一个 `"`）起找到字符串结束后的下标；未闭合时到文本末尾（由 `JSON.parse` 报错）。 */
function stringEnd(text: string, start: number): number {
  let i = start + 1
  while (i < text.length) {
    if (text[i] === '\\') i += 2
    else if (text[i] === '"') return i + 1
    else i += 1
  }
  return text.length
}
