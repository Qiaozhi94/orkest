/**
 * F018 的两处归一化（从 `mapping.ts` 拆出：文件规模）：
 *
 * - {@link approvalSubjectFor}：审批请求 → 归一化调用摘要 `subject`（IR-001；design §4 Executor Contract 的 Codex 行）。
 *   `tool` 取审批请求类型、`call_id` 取 `itemId`（与 `tool_use.callId` 同值）、命令取原文、补丁取文件列表、
 *   `cwd` 取请求自带的值（`reported`）。字段取不到就不填，不猜；请求没带 cwd 时 `unknown`，不拿工作区冒充。
 * - {@link toolResultStatus}：item 终态 → 统一事件顶层 `status`（design §4「结果状态保真」第 1 条）。
 */

import type { ApprovalSubject, ToolResultStatus } from '@qiaozhi/orkest-contracts'

import { asRecord, textOf } from './json.ts'

/** 审批请求方法 → 请求类型（`subject.tool`）；旧名映射到同一类型，规则与留痕不因协议代际分裂。 */
const REQUEST_TYPES: Readonly<Record<string, string>> = {
  'item/commandExecution/requestApproval': 'commandExecution',
  execCommandApproval: 'commandExecution',
  'item/fileChange/requestApproval': 'fileChange',
  applyPatchApproval: 'fileChange',
  'item/permissions/requestApproval': 'permissions',
}

/** 不需要引号的 shell 词（与 Python `shlex.quote` 同口径）。 */
const SHELL_SAFE = /^[\w@%+=:,./-]+$/u

/** 单个参数按 POSIX shell 规则加引号：拼回的原文能被同一 shell 还原成同一组参数。 */
function shellQuote(arg: string): string {
  if (arg.length > 0 && SHELL_SAFE.test(arg)) return arg
  return `'${arg.replaceAll("'", `'\\''`)}'`
}

/** Codex 自己加的 shell 包装：`<shell> -lc <脚本>`（v2 字符串形态；shell 取用户的登录 shell）。 */
const SHELL_WRAPPER = /^(?:\S*\/)?(?:bash|zsh|sh|dash|ksh) -l?c (.+)$/su
const WRAPPER_FLAGS = new Set(['-lc', '-c'])
const WRAPPER_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh'])
/** 单词外不得出现的未加引号字符：空白（多于一个词）与 shell 元字符（含展开）。 */
const UNQUOTED_SPECIAL = /[\s;&|<>()$`*?[\]{}~#]/u

/**
 * 按 POSIX 规则把恰好一个 shell 词还原成它的值；不是单个词（有未加引号的空白或元字符）或引号不闭合返回 undefined。
 * 只认引号与反斜杠，不做任何展开——双引号里有 `$` / `` ` `` 时不还原，保留包装原文。
 */
function singleShellWord(text: string): string | undefined {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end === -1) return undefined
      out += text.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      let j = i + 1
      for (; j < text.length && text[j] !== '"'; j++) {
        const d = text[j] as string
        if (d === '$' || d === '`') return undefined
        if (d === '\\' && j + 1 < text.length && '$`"\\\n'.includes(text[j + 1] as string)) out += text[++j] as string
        else out += d
      }
      if (j >= text.length) return undefined
      i = j
    } else if (c === '\\' && i + 1 < text.length) {
      out += text[++i] as string
    } else if (UNQUOTED_SPECIAL.test(c)) {
      return undefined
    } else {
      out += c
    }
  }
  return out
}

/**
 * 命令原文：v2 是字符串（含 Codex 加的 shell 包装，如 `/usr/bin/zsh -lc '…'`），旧名请求是参数数组。
 * 包装是 Codex 自己加的，被执行的是包装里的脚本（与请求的 `commandActions[].command` 同一份）：剥掉包装，规则与红线才对得上——
 * 否则整条命令只有一段 `zsh`，红线「强推远端」永不命中、标准档规则与预置只读包也永不命中（T033 冒烟发现）。剥不干净时保留原文。
 */
function commandOf(value: unknown): string | undefined {
  if (typeof value === 'string') {
    if (value.length === 0) return undefined
    const m = SHELL_WRAPPER.exec(value)
    const script = m === null ? undefined : singleShellWord(m[1] as string)
    return script !== undefined && script.length > 0 ? script : value
  }
  if (Array.isArray(value) && value.length > 0 && value.every(part => typeof part === 'string')) {
    const argv = value as string[]
    const shell = argv[0]?.split('/').pop() ?? ''
    if (argv.length === 3 && WRAPPER_SHELLS.has(shell) && WRAPPER_FLAGS.has(argv[1] as string) && (argv[2] as string).length > 0) return argv[2]
    return argv.map(shellQuote).join(' ')
  }
  return undefined
}

/** `fileChange` item 的改动列表 → 路径（`changes: [{ path, kind, diff }]`）。 */
export function changedPaths(item: Record<string, unknown>): readonly string[] | undefined {
  if (!Array.isArray(item.changes)) return undefined
  const paths = item.changes.map(change => textOf(asRecord(change).path)).filter((p): p is string => p !== undefined)
  return paths.length > 0 ? paths : undefined
}

/** 补丁请求的文件列表：请求自带（旧名 `fileChanges` 的键 / `changes`）优先，否则取同一 item 的 `item/started`。 */
function patchPaths(data: Record<string, unknown>, callId: string | undefined, known: (itemId: string) => readonly string[] | undefined) {
  const fileChanges = asRecord(data.fileChanges)
  const keys = Object.keys(fileChanges)
  if (keys.length > 0) return keys
  return changedPaths(data) ?? (callId === undefined ? undefined : known(callId))
}

/**
 * 审批请求 → 调用摘要；不是审批请求返回 undefined。
 * @param known - 按 itemId 取 `item/started` 时记下的补丁文件列表（v2 的补丁请求本身不带改动）。
 */
export function approvalSubjectFor(
  method: string,
  params: unknown,
  known: (itemId: string) => readonly string[] | undefined = () => undefined,
): ApprovalSubject | undefined {
  const tool = REQUEST_TYPES[method]
  if (tool === undefined) return undefined
  const data = asRecord(params)
  const callId = textOf(data.itemId) ?? textOf(data.callId)
  const command = tool === 'commandExecution' ? commandOf(data.command) : undefined
  const paths = tool === 'fileChange' ? patchPaths(data, callId, known) : undefined
  const cwd = textOf(data.cwd)
  return {
    tool,
    ...(callId === undefined ? {} : { call_id: callId }),
    ...(command === undefined ? {} : { command }),
    ...(paths === undefined ? {} : { paths }),
    ...(cwd === undefined ? {} : { cwd }),
    cwd_source: cwd === undefined ? 'unknown' : 'reported',
  }
}

const FAILED_STATUSES = new Set(['failed', 'declined', 'denied', 'rejected', 'error'])
const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'interrupted', 'aborted'])

/**
 * 工具 item 的终态 → 统一 `status`：失败 / 被拒 → `failed`，取消 → `cancelled`，完成 → `completed`；
 * `commandExecution` 退出码非零按 `failed`。没有状态字段时按「`item/completed` 即完成」，带错误则 `failed`；
 * 认不出的状态值不填（不猜）。
 */
export function toolResultStatus(type: string, item: Record<string, unknown>): ToolResultStatus | undefined {
  const raw = textOf(item.status)
  if (raw !== undefined && FAILED_STATUSES.has(raw)) return 'failed'
  if (raw !== undefined && CANCELLED_STATUSES.has(raw)) return 'cancelled'
  if (raw !== undefined && raw !== 'completed') return undefined
  if (type === 'commandExecution' && typeof item.exitCode === 'number' && item.exitCode !== 0) return 'failed'
  if (raw === undefined && item.error !== undefined && item.error !== null) return 'failed'
  return 'completed'
}
