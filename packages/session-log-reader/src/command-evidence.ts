/**
 * F016 T026 — 按执行器的命令证据取值表 `COMMAND_EVIDENCE_SHAPES`（design §5「命令核对」；DQ-001 / T002 探针结论）。
 *
 * 成员会话日志里的 shell 调用：命令原文与退出码各执行器放的位置不同；**结果正文一律先按 JSON 解析**（DOC-007），成败**只看退出码**、
 * 不看日志错误标志（OpenCode / zcode 非零退出没有错误标志）。审批拒绝不在这里判——以 Core 审批记录为准（zcode 被拒的调用没有结果）。
 *
 * | 执行器 | 工具名 | 命令原文 | 退出码 |
 * |---|---|---|---|
 * | claude-code | `Bash` | `arguments.command` | 正文 `{ content, isError }`：`isError` 假 → 0；真且 `content` 以 `Exit code N` 开头 → N；否则取不到 |
 * | codex | `exec_command` | 确定性拆 `arguments.command` 的 `<shell> -lc <脚本>`；拆不出时单个 `unknown` 类型的 `arguments.actions` 即原文；都没有标 `legacy` | 正文顶层 `exitCode` |
 * | opencode | `bash` | 入参补充 `supplement.command`（`tool/result.meta`） | 正文 `metadata.exit` |
 * | zcode | `Bash` | `arguments.command` | 正文 `perf.detail.command.exitCode` |
 * | dsh-native | `bash` | `arguments.command`（ACP `rawInput`） | 正文是 ACP 内容数组的 JSON，文本块拼接后按**末行**标记判（见下） |
 *
 * dsh 原生（F041 T021，design §4「Event / Trace Contract」；dsh 0.2.1 `tool-bash/src/render.ts`、R2-7 实测）：状态位不论成败都是
 * completed（#28），成败只看正文末行。先剥掉工具层截断尾注（末尾 `\n\n(… Full formatted result stored at: …)`），再按末行锚定：
 * `[exit code: N]` → N；`[killed by signal: X]` / `[timed out after Nms]` / `[stopped: …]` / 沙箱拒绝标记 / 升级提示 → 确定失败、无退出码
 * （`failure` 记标记原文）；转入后台作业（`[still running …; moved to background job …]`）→ 结果未知——0.2.1 是标记 + 说明行（标记在
 * 倒数第二行），**0.2.2 起标记就是末行**（上游 70eab5706e，`renderPromoted`；F052 FR-008，`evidence/f052-tails-jobs.json` 实测），两种都认；
 * 有截断尾注而剥掉后末行没有退出码标记 → 结果未知（F041-DOC-024）；**没有任何标记且没有截断尾注**才判 0。错误标志为真（中止、基础设施
 * 失败）→ 结果未知。0.2.2 的 runtime-context 改用 `<system-reminder>` 包裹，它只在成员私有 dsh 会话里、不经 ACP，镜像会话里没有它，
 * 命令证据不受影响（F052 FR-014，`evidence/f052-tails-member-session.jsonl` 实测）。
 *
 * Codex（F016-CODE-006，codex 0.162 实测 `spikes/command-evidence-probe/evidence/codex/code006-0.162*`）：`commandActions` 是 `parse_command`
 * 的 UI 摘要——归入 read / search / listFiles 的命令会去掉 `cd x &&`、`|| true`、管道尾段、把 `a || b` 拆成两条、重新加引号，而退出码是
 * 整段脚本的；只有「单个 unknown」照录脚本原文（12 / 12 实测形态）。所以先从包装 `/bin/bash -lc '<脚本>'` 里**确定性**拆出脚本（整段是
 * 一个 shell 词：单引号段、不含 `$` / 反引号 / `\` / `!` / `"` 的双引号段、安全字符拼接而成；否则拆不出），拆不出才信单个 unknown
 * （heredoc / 长脚本等形态下它是否逐字照录无实测证明，F016-CODE-061）。
 */
import type { LoggedToolCall } from './anchor-turn.ts'

export interface CommandEvidence {
  /** 命令原文（Codex 拆不出脚本时是 shell 包装后的串，见 `legacy`）。 */
  readonly command: string | undefined
  /** Codex 拆不出脚本、只有包装后的命令：不能与清单完全相等，核对一律记 modified。 */
  readonly legacy?: true
  readonly exitCode: number | undefined
  /**
   * 没有退出码、但正文标记确定是失败（F041 T021：dsh 原生的超时 / 被信号终止 / 被停止 / 沙箱拒绝）：触发判定的末行标记原文。
   * 有它时核对记 failed（不带退出码）；`exitCode` 与它不会同时出现。
   */
  readonly failure?: string
  /** 输出正文（缺省不截断；`outputMax` 只截断这一项——退出码与命令原文总从完整正文取，F016-CODE-005）。 */
  readonly output?: string
}

export interface CommandEvidenceOptions {
  /** 输出正文的长度上限（字符）。 */
  readonly outputMax?: number
}

interface Shape {
  readonly tool: string
  readonly command: (args: Record<string, unknown> | undefined, call: LoggedToolCall) => { readonly command: string | undefined; readonly legacy?: true }
  /** `result` 是结果正文按 JSON 解析出的值（解析不了为 undefined）。 */
  readonly exit: (result: unknown, call: LoggedToolCall) => number | undefined
  /** 无退出码时的确定失败（缺省没有）。 */
  readonly failure?: (result: unknown, call: LoggedToolCall) => string | undefined
  readonly output: (result: unknown) => string | undefined
}

const asObject = (value: unknown): Record<string, unknown> | undefined => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined)
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const asInt = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? value : undefined)
const at = (value: unknown, ...path: readonly string[]): unknown => path.reduce<unknown>((v, k) => asObject(v)?.[k], value)

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

const argCommand = (args: Record<string, unknown> | undefined) => ({ command: asString(args?.command) })

/** dsh 原生结果正文（ACP `tool_call_update.content` 的 JSON）里的文本块按序拼接；不是内容数组或没有文本块 → undefined。 */
function acpText(result: unknown): string | undefined {
  if (!Array.isArray(result)) return undefined
  const texts = result.flatMap(block => {
    const inner = asObject(asObject(block)?.content)
    return asObject(block)?.type === 'content' && inner?.type === 'text' && typeof inner.text === 'string' ? [inner.text] : []
  })
  return texts.length === 0 ? undefined : texts.join('')
}

/** 工具层截断尾注（dsh 0.2.1 `spill-policy/src/notice.ts`：`\n\n(` + 省略说明 + ` Full formatted result stored at: ` + 位置 + 说明 + `)`，在正文最末）。 */
const SPILL_TRAILER = /(?:^|\n\n)\([^\n]* Full formatted result stored at: [^\n]*\)$/u
const EXIT_MARKER = /^\[exit code: (\d+)\]$/u
/** 确定失败的末行标记（`tool-bash/src/render.ts`：沙箱拒绝、升级提示、超时、停止、信号；退出码行总在最后，没有它时末行是这些之一）。 */
const FAILURE_MARKERS: readonly RegExp[] = [
  /^\[killed by signal: [^\]\n]+\]$/u,
  /^\[timed out after \d+ms\]$/u,
  /^\[stopped: [^\n]*\]$/u,
  /^\[sandbox: file access denied under [^\]\n]+ mode\]$/u,
  /^\[sandbox: escalation available — [^\n]*\]$/u,
]
/** 转入后台作业（`renderPromoted`）：0.2.1 倒数第二行是这个标记、末行是说明；0.2.2 起它就是末行（F052 FR-008）。正文没有退出码。 */
const PROMOTED = /^\[still running after \d+ms; moved to background job [^\]\n]+\]$/u

type DshOutcome = { readonly exitCode: number } | { readonly failure: string } | undefined

/** 按末行标记判 dsh 原生 bash 的结果（见文件头）；结果未知 → undefined。 */
function dshBashOutcome(result: unknown, call: LoggedToolCall): DshOutcome {
  if (call.result !== 'executed') return undefined
  const full = acpText(result)
  if (full === undefined) return undefined
  const trailer = SPILL_TRAILER.exec(full)
  const text = trailer === null ? full : full.slice(0, trailer.index)
  const lines = text.split('\n')
  const last = lines.at(-1) ?? ''
  const exit = EXIT_MARKER.exec(last)
  if (exit !== null) return { exitCode: Number(exit[1]) }
  if (FAILURE_MARKERS.some(m => m.test(last))) return { failure: last }
  // 转入后台作业：0.2.2 标记在末行、0.2.1 在倒数第二行（其后是说明行）——都不是退出码 0（F052 FR-008，#34）。
  if (PROMOTED.test(last)) return undefined
  if (lines.length >= 2 && PROMOTED.test(lines.at(-2) ?? '')) return undefined
  // 截断而末行没有退出码标记：不能断定是 0（F041-DOC-024）。
  return trailer === null ? { exitCode: 0 } : undefined
}
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((a): a is string => typeof a === 'string') : [])

/** 包装形态：`[<路径>/]bash|zsh|sh -lc <一个 shell 词>`（codex 实测 `/bin/bash -lc`、旧日志 `/usr/bin/zsh -lc`）。 */
const SHELL_WRAP = /^(?:\/\S*\/)?(?:bash|zsh|sh) -l?c (.+)$/su
/** 引号外允许的字符（不会被 shell 解释的）。 */
const SAFE_BARE = /^[\w@%+=:,./-]$/u
/** 双引号里会展开或转义的字符（含 `!`：交互 shell 的历史展开）。 */
const UNSAFE_IN_DOUBLE = /[$`\\!]/u

/** 把一个 shell 词按 POSIX 引号规则还原成字面值；不是**确定的单个词**（有空白、元字符、反斜杠、可展开写法）→ undefined。 */
function singleShellWord(word: string): string | undefined {
  let out = ''
  let i = 0
  while (i < word.length) {
    const ch = word[i] as string
    if (ch === "'" || ch === '"') {
      const end = word.indexOf(ch, i + 1)
      if (end === -1) return undefined
      const inner = word.slice(i + 1, end)
      if (ch === '"' && UNSAFE_IN_DOUBLE.test(inner)) return undefined
      out += inner
      i = end + 1
      continue
    }
    if (!SAFE_BARE.test(ch)) return undefined
    out += ch
    i++
  }
  return out
}

/** `<shell> -lc <脚本>` 包装里的脚本（确定性拆包）；不是这种形态或拆不确定 → undefined。 */
export function unwrapShellScript(wrapped: string): string | undefined {
  const m = SHELL_WRAP.exec(wrapped)
  return m === null ? undefined : singleShellWord(m[1] as string)
}

export const COMMAND_EVIDENCE_SHAPES: Readonly<Record<string, Shape>> = {
  'claude-code': {
    tool: 'Bash',
    command: argCommand,
    exit: value => {
      const result = asObject(value)
      if (result === undefined) return undefined
      if (result.isError === false) return 0
      const prefix = /^Exit code (\d+)/u.exec(asString(result.content) ?? '')
      return result.isError === true && prefix !== null ? Number(prefix[1]) : undefined
    },
    output: result => asString(asObject(result)?.content),
  },
  codex: {
    tool: 'exec_command',
    command: args => {
      // 包装能确定性拆出时以拆解结果为准（F016-CODE-061：单个 unknown 的 action 与脚本逐字相同只在实测形态上成立，heredoc / 长脚本无证明）；
      // 拆不出才退回单个 unknown 的 action 原文；都没有 → 包装原文标 legacy（核对不算相等）。
      const wrapped = asString(args?.command)
      const script = wrapped === undefined ? undefined : unwrapShellScript(wrapped)
      if (script !== undefined) return { command: script }
      const actions = asStrings(args?.actions)
      const types = asStrings(args?.actionTypes)
      if (actions.length === 1 && types.length === 1 && types[0] === 'unknown') return { command: actions[0] }
      return wrapped === undefined ? { command: undefined } : { command: wrapped, legacy: true }
    },
    exit: result => asInt(asObject(result)?.exitCode),
    output: result => asString(asObject(result)?.aggregatedOutput),
  },
  opencode: {
    tool: 'bash',
    command: (_args, call) => ({ command: asString(asObject(call.supplement)?.command) }),
    exit: result => asInt(at(result, 'metadata', 'exit')),
    output: result => asString(asObject(result)?.output),
  },
  zcode: {
    tool: 'Bash',
    command: argCommand,
    exit: result => asInt(at(result, 'perf', 'detail', 'command', 'exitCode')),
    output: result => asString(asObject(result)?.content),
  },
  'dsh-native': {
    tool: 'bash',
    command: argCommand,
    exit: (result, call) => {
      const outcome = dshBashOutcome(result, call)
      return outcome !== undefined && 'exitCode' in outcome ? outcome.exitCode : undefined
    },
    failure: (result, call) => {
      const outcome = dshBashOutcome(result, call)
      return outcome !== undefined && 'failure' in outcome ? outcome.failure : undefined
    },
    output: acpText,
  },
}

/**
 * 一次调用的命令证据；不是该执行器的 shell 工具（或执行器不在表里）→ undefined。`call.resultText` 须是**完整**正文：
 * 各执行器的正文都是 JSON，截断后解析不了、退出码就丢了（F016-CODE-005）——要限长用 `outputMax`，它只截断输出。
 */
export function commandEvidenceOf(executorId: string, call: LoggedToolCall, options: CommandEvidenceOptions = {}): CommandEvidence | undefined {
  const shape = Object.hasOwn(COMMAND_EVIDENCE_SHAPES, executorId) ? COMMAND_EVIDENCE_SHAPES[executorId] : undefined
  if (shape === undefined || call.name !== shape.tool) return undefined
  const { command, legacy } = shape.command(asObject(parseJson(call.argumentsText)), call)
  const result = parseJson(call.resultText)
  const full = shape.output(result)
  const max = options.outputMax
  const output = full === undefined || max === undefined || full.length <= max ? full : full.slice(0, max)
  const exitCode = shape.exit(result, call)
  const failure = exitCode === undefined ? shape.failure?.(result, call) : undefined
  return { command, ...(legacy === undefined ? {} : { legacy }), exitCode, ...(failure === undefined ? {} : { failure }), ...(output === undefined ? {} : { output }) }
}
