/**
 * F018 冒烟修复 — 红线深入 `sh -c` / `bash -c` / `zsh -c` / `dash -c` 的脚本（design §5.1、§5.7、§5.9；R-007 §2.2 第 1 条）。
 *
 * 模型自己写 `bash -c "git push -f"` 时，外层解析只看见 `bash` 一条命令，引号里的强推与删除都漏判。
 * 这里把 `<sh|bash|zsh|dash> [选项] -c <词>`（含 `-lc`、`-ec` 一类组合短选项，穿过 sudo / 包装器）的那个词
 * 当脚本递归解析、展平进命令列表，**只给红线（deny / ask 语义）用**；allow 侧（预置只读包、标准档规则）仍只看外层，
 * 保持保守。递归深度有上限，超过或脚本解析不了即整条不可解析，调用方按「解析不了且原文含触发词」处理。
 */
import { denyPatternMatches, denyViews, isLiteralWord } from './bash-matcher.ts'
import { parseShell, type ShellCommand, type ShellParse, type ShellRedirect, type ShellWord } from './bash-parse.ts'

/** `-c` 脚本最多展开的层数；超过即不可解析。 */
export const MAX_SCRIPT_DEPTH = 3

/** 会把 `-c` 后的词当脚本执行的 shell。 */
export const SCRIPT_SHELLS = ['sh', 'bash', 'zsh', 'dash'] as const

const SHELL_SET = new Set<string>(SCRIPT_SHELLS)
/** 另吞一个参数的选项。 */
const OPTIONS_WITH_ARG = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])

type ParsedShell = Extract<ShellParse, { ok: true }>

/** 一个候选形态是不是 `-c` 调用；是则返回脚本词。 */
function scriptWordOf(words: readonly ShellWord[]): ShellWord | undefined {
  const head = words[0]
  if (!isLiteralWord(head) || !SHELL_SET.has(head.text.split('/').pop() ?? '')) return undefined
  let command = false
  let k = 1
  for (; k < words.length; k++) {
    const t = (words[k] as ShellWord).text
    if (t === '--' || t === '-') {
      k++
      break
    }
    if (OPTIONS_WITH_ARG.has(t)) k++
    else if (/^-[A-Za-z]+$/.test(t)) command ||= t.includes('c')
    else if (!/^\+[A-Za-z]+$/.test(t) && !t.startsWith('--')) break
  }
  return command ? words[k] : undefined
}

/** 一条命令（穿过 sudo / 包装器后）若是 `<shell> [选项] -c <词>`，返回那个词；否则 undefined。 */
export function shellScriptOf(cmd: ShellCommand): ShellWord | undefined {
  for (const view of denyViews(cmd)) {
    const script = scriptWordOf(view)
    if (script !== undefined) return script
  }
  return undefined
}

/**
 * 把 `-c` 脚本递归展平进命令列表（只给红线用）：脚本里的命令紧跟在外层命令之后、标为嵌套；
 * 外层命令的连接符改记 `&&`、由脚本最后一条继承原连接符，删除红线的 `cd` 追踪因此按子 shell 的并集处理。
 * 没有 `-c` 调用时原样返回入参。
 */
export function expandShellScripts(parsed: ParsedShell, depth = 0): ShellParse {
  const commands: ShellCommand[] = []
  const redirects: ShellRedirect[] = [...parsed.redirects]
  let changed = false
  for (const cmd of parsed.commands) {
    const script = shellScriptOf(cmd)
    if (script === undefined) {
      commands.push(cmd)
      continue
    }
    // `$'…'` 的值要运行时才定，重新解析会把整段当一个词，漏掉其中命令
    if (depth >= MAX_SCRIPT_DEPTH || (script.expansion && script.text.includes("$'"))) return { ok: false, reason: 'unsupported' }
    const inner = parseShell(script.text)
    if (!inner.ok && inner.reason === 'empty') {
      commands.push(cmd)
      continue
    }
    const expanded = inner.ok ? expandShellScripts(inner, depth + 1) : inner
    if (!expanded.ok) return expanded
    changed = true
    const last = expanded.commands.length - 1
    commands.push({ ...cmd, joiner: last >= 0 ? '&&' : cmd.joiner })
    expanded.commands.forEach((c, j) => commands.push({ ...c, nested: true, joiner: j === last ? cmd.joiner : c.joiner }))
    redirects.push(...expanded.redirects)
  }
  return changed ? { ok: true, commands, redirects } : parsed
}

/** 红线用的解析：外层解析后再展开 `-c` 脚本；任一层解析不了即不可解析。 */
export function parseShellForRedLines(source: string): ShellParse {
  const parsed = parseShell(source)
  return parsed.ok ? expandShellScripts(parsed) : parsed
}

/** 便捷入口：任一段（含 `-c` 脚本里的命令）命中 deny / ask 规则；无法解析按命中（保守）。 */
export function bashDenyMatches(command: string, pattern: string): boolean {
  const parsed = parseShellForRedLines(command)
  return !parsed.ok || parsed.commands.some(c => denyPatternMatches(c, pattern))
}
