/**
 * F038（FR-007「附加」；CODE-006）—— 新建页卡片的「＋ 附加」：把本机的文本文件附进第一条指令。
 * 文件只在浏览器里读，**发送前零写入**（不上传、不落盘）；发送时以围栏代码块附在指令正文末尾，成员按文本读到。
 * 上限：文件个数、单个大小、总大小；二进制（含 NUL 字符）与重名文件拒收并写明原因。纯函数，node 单测覆盖。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/attachments
 */

export const ATTACHMENT_LIMITS = { maxFiles: 5, maxFileBytes: 64 * 1024, maxTotalBytes: 160 * 1024 } as const

export interface Attachment {
  readonly name: string
  readonly text: string
  readonly bytes: number
}

export interface IncomingFile {
  readonly name: string
  readonly bytes: number
  readonly text: string
}

export interface Rejected {
  readonly name: string
  readonly reason: string
}

export interface MergeResult {
  readonly attachments: readonly Attachment[]
  readonly rejected: readonly Rejected[]
}

const kib = (n: number): string => `${String(Math.round(n / 1024))} KiB`

/** 把新选的文件并入已附加的：逐个判定，收得下的收，收不下的写明原因（不整批拒绝）。 */
export function mergeAttachments(current: readonly Attachment[], incoming: readonly IncomingFile[]): MergeResult {
  const attachments = [...current]
  const rejected: Rejected[] = []
  let total = attachments.reduce((n, a) => n + a.bytes, 0)
  for (const f of incoming) {
    const reason = attachments.some(a => a.name === f.name) ? '已经附加过同名文件'
      : f.text.includes('\u0000') ? '看起来不是文本文件'
      : f.bytes > ATTACHMENT_LIMITS.maxFileBytes ? `超过单个文件上限 ${kib(ATTACHMENT_LIMITS.maxFileBytes)}`
      : attachments.length >= ATTACHMENT_LIMITS.maxFiles ? `最多附加 ${String(ATTACHMENT_LIMITS.maxFiles)} 个文件`
      : total + f.bytes > ATTACHMENT_LIMITS.maxTotalBytes ? `附件总大小超过上限 ${kib(ATTACHMENT_LIMITS.maxTotalBytes)}`
      : undefined
    if (reason !== undefined) { rejected.push({ name: f.name, reason }); continue }
    attachments.push({ name: f.name, text: f.text, bytes: f.bytes })
    total += f.bytes
  }
  return { attachments, rejected }
}

export function removeAttachment(current: readonly Attachment[], name: string): readonly Attachment[] {
  return current.filter(a => a.name !== name)
}

/** 围栏要比正文里最长的反引号连续段更长，否则文件里的代码块会提前截断围栏。 */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map(run => run.length))
  return '`'.repeat(Math.max(3, longest + 1))
}

/** 指令正文 + 附件（没有附件时原样返回）。 */
export function bodyWithAttachments(body: string, attachments: readonly Attachment[]): string {
  if (attachments.length === 0) return body
  const blocks = attachments.map(a => {
    const fence = fenceFor(a.text)
    return `附件 ${a.name}：\n${fence}\n${a.text}${a.text.endsWith('\n') ? '' : '\n'}${fence}`
  })
  return `${body}\n\n---\n${blocks.join('\n\n')}`
}

/** 拒收原因汇总成一行提示（没有拒收返回 undefined）。 */
export function rejectedNoticeOf(rejected: readonly Rejected[]): string | undefined {
  return rejected.length === 0 ? undefined : `未附加：${rejected.map(r => `${r.name}（${r.reason}）`).join('；')}`
}

/**
 * 附件集合的签名（空串 = 没有附件）：并进 clientMessageId，附件变了就是另一条消息——
 * 否则同一草稿加了附件后重发，同 id 异正文会被 Core 判 `idempotency_conflict`。只含 `[a-z0-9]`，path-safe。
 */
export function attachmentSignature(attachments: readonly Attachment[]): string {
  if (attachments.length === 0) return ''
  let h = 5381
  for (const ch of attachments.map(a => `${a.name}\u0000${a.text}`).join('\u0001')) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0
  return `a${h.toString(16)}`
}

/**
 * 新建任务时目标与首派指令的分工（F038-CODE-039，用户裁决 #3）：任务目标只放用户写的目标（目标进每次派工的装配、列表投影与搜索）；
 * 附件只随首派指令下发。没有附件时不带 `instruction`（Core 缺省 = 目标）。
 */
export function taskStartTextOf(goal: string, attachments: readonly Attachment[]): { readonly goal: string; readonly instruction?: string } {
  const g = goal.trim()
  return attachments.length === 0 ? { goal: g } : { goal: g, instruction: bodyWithAttachments(g, attachments) }
}

export const ONLY_CREATE_WITH_ATTACHMENTS = '附件随发送下发，仅创建不带附件：先移除附件，或点发送'

/** 「仅创建」不派工，没有地方带附件：有附件时置灰并写明原因（没有附件返回 undefined）。 */
export const onlyCreateDisabledReason = (attachments: readonly Attachment[]): string | undefined => (attachments.length === 0 ? undefined : ONLY_CREATE_WITH_ATTACHMENTS)
