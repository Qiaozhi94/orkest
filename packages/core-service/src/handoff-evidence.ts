/**
 * F016 T006 — `handoff.evidence` 的受理（spec `FR-011` / `IR-005`；design §4「`handoff` 的 `evidence` 参数」）。
 *
 * Core 只校验形状与上限（全部对象不收多余字段）：不合 schema 的条目逐条拒绝（`invalid_shape`），超出条数上限的合并为一条（`over_limit`），其余照收；`commands` 只在「验证」
 * 实例的 `design` / `impl` 节点收，`failure_class` 只在执行派工收；独立 Room（无任务）整体 `no_task`。锚点、主张归属等语义由 Evidence
 * 插件在本轮结束后校验——Core 不知道 Artifact / Evidence 的存在。结果随该次调用记在 `HandoffSuggestion.evidence`，与建议本身的
 * 判定无关（与 F015 `outputs` 同理由）。
 */
import { CLAIM_PROPOSAL_KINDS, EXECUTE_FAILURE_CLASSES, FINDING_SEVERITIES, FINDING_UPDATE_STATES } from '@qiaozhi/orkest-contracts'
import type { DeclaredEvidence, EvidenceField, EvidenceRejectionCode, HandoffEvidence, WorkMode } from '@qiaozhi/orkest-contracts'

type Json = Record<string, unknown>

/** 各字段条数上限（`over_limit`）；`commands` 也是执行结果 `detail` 的条数上限（record-outcome.ts，F016-CODE-081）。 */
export const EVIDENCE_LIMITS = { findings: 30, finding_updates: 50, claim_results: 50, claim_proposals: 20, commands: 20 } as const
const LIMITS = EVIDENCE_LIMITS
/** 清单单条命令的长度上限。 */
export const EVIDENCE_COMMAND_MAX_LENGTH = 2000
const str = (max?: number) => ({ type: 'string', ...(max === undefined ? {} : { maxLength: max }) })
const strict = (required: readonly string[], properties: Json) => ({ type: 'object', additionalProperties: false, required, properties })
const arrayOf = (max: number, items: Json) => ({ type: 'array', maxItems: max, items })

/** `handoff` schema 里的 `evidence`（Codex 的工具声明随 thread 固化，旧会话没有它）。 */
export const EVIDENCE_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  description: '结构化证据（可选）：检视意见 findings、对已收到 Finding 的回应 finding_updates、按指令里 <claim_id>@<rev> 回报的 claim_results、'
    + '基线变更提议 claim_proposals、验证设计 / 实现给出的命令清单 commands、执行失败的分类 failure_class。标识只能照抄指令或协作元信息里出现过的。',
  properties: {
    findings: arrayOf(LIMITS.findings, strict(['severity', 'body'], {
      severity: { enum: [...FINDING_SEVERITIES] }, body: str(4000), claim_id: str(), artifact: str(), path: str(),
      lines: strict(['start', 'end'], { side: { enum: ['old', 'new'] }, start: { type: 'integer', minimum: 1 }, end: { type: 'integer', minimum: 1 } }),
    })),
    finding_updates: arrayOf(LIMITS.finding_updates, strict(['id', 'state'], { id: str(), state: { enum: [...FINDING_UPDATE_STATES] }, note: str(2000), revision: str() })),
    claim_results: arrayOf(LIMITS.claim_results, strict(['claim_id', 'rev', 'result'], {
      claim_id: str(), rev: { type: 'integer', minimum: 1 }, result: { enum: ['pass', 'fail'] }, argument: str(2000), refs: { type: 'array', maxItems: 10, items: { type: 'string' } },
    })),
    claim_proposals: arrayOf(LIMITS.claim_proposals, strict(['kind', 'reason'], { kind: { enum: [...CLAIM_PROPOSAL_KINDS] }, claim_id: str(), text: str(1000), reason: str(2000) })),
    commands: arrayOf(LIMITS.commands, strict(['command'], { command: { ...str(EVIDENCE_COMMAND_MAX_LENGTH), pattern: '\\S' }, purpose: str(200), claim_ids: { type: 'array', maxItems: 20, items: { type: 'string' } } })),
    failure_class: strict(['class', 'reason'], { class: { enum: [...EXECUTE_FAILURE_CLASSES] }, reason: str(2000) }),
  },
})

// ---------------------------------------------------------------- 形状校验（与上面的 schema 同口径，手写以给出逐条结果）

const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)
const onlyKeys = (o: Json, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k))
const isStr = (v: unknown, max = Infinity) => typeof v === 'string' && v.length <= max
const optStr = (v: unknown, max = Infinity) => v === undefined || isStr(v, max)
const isPosInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v)
const strList = (v: unknown, max: number) => v === undefined || (Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string'))

const ITEM_OK: Readonly<Record<Exclude<EvidenceField, 'failure_class'>, (o: Json) => boolean>> = {
  findings: o => onlyKeys(o, ['severity', 'body', 'claim_id', 'artifact', 'path', 'lines']) && oneOf(o.severity, FINDING_SEVERITIES) && isStr(o.body, 4000)
    && optStr(o.claim_id) && optStr(o.artifact) && optStr(o.path)
    && (o.lines === undefined || (isObj(o.lines) && onlyKeys(o.lines, ['side', 'start', 'end']) && isPosInt(o.lines.start) && isPosInt(o.lines.end) && (o.lines.side === undefined || oneOf(o.lines.side, ['old', 'new'])))),
  finding_updates: o => onlyKeys(o, ['id', 'state', 'note', 'revision']) && isStr(o.id) && oneOf(o.state, FINDING_UPDATE_STATES) && optStr(o.note, 2000) && optStr(o.revision),
  claim_results: o => onlyKeys(o, ['claim_id', 'rev', 'result', 'argument', 'refs']) && isStr(o.claim_id) && isPosInt(o.rev) && oneOf(o.result, ['pass', 'fail'])
    && optStr(o.argument, 2000) && strList(o.refs, 10),
  claim_proposals: o => onlyKeys(o, ['kind', 'claim_id', 'text', 'reason']) && oneOf(o.kind, CLAIM_PROPOSAL_KINDS) && optStr(o.claim_id) && optStr(o.text, 1000) && isStr(o.reason, 2000),
  // 空 / 纯空白的命令不收：核对时它匹配任意调用为 modified、或空调用 passed（F016-CODE-037）。
  commands: o => onlyKeys(o, ['command', 'purpose', 'claim_ids']) && isStr(o.command, EVIDENCE_COMMAND_MAX_LENGTH) && (o.command as string).trim().length > 0 && optStr(o.purpose, 200) && strList(o.claim_ids, 20),
}

const failureClassOk = (v: unknown) => isObj(v) && onlyKeys(v, ['class', 'reason']) && oneOf(v.class, EXECUTE_FAILURE_CLASSES) && isStr(v.reason, 2000)

export interface EvidenceContext {
  readonly hasTask: boolean
  readonly mode: WorkMode | undefined
  /** 派工所在的行为组合实例节点（没有实例记录时缺省）。 */
  readonly node?: { readonly comboId: string; readonly nodeId: string }
}

type Rejected = DeclaredEvidence['rejected'][number]

/** 规范化一次调用的 `evidence`；没有该字段返回 undefined（记录里不写，旧行为不变）。 */
export function evidenceOf(raw: unknown, ctx: EvidenceContext): DeclaredEvidence | undefined {
  if (raw === undefined) return undefined
  if (!isObj(raw)) return { accepted: {}, rejected: [{ field: 'evidence', reason: 'invalid_shape' }] }
  if (!ctx.hasTask) return { accepted: {}, rejected: [{ field: 'evidence', reason: 'no_task' }] }
  const rejected: Rejected[] = []
  const accepted: Record<string, unknown> = {}
  const reject = (field: Rejected['field'], reason: EvidenceRejectionCode, index?: number) => { rejected.push({ field, reason, ...(index === undefined ? {} : { index }) }) }
  if (!onlyKeys(raw, ['findings', 'finding_updates', 'claim_results', 'claim_proposals', 'commands', 'failure_class'])) reject('evidence', 'invalid_shape')
  for (const field of ['findings', 'finding_updates', 'claim_results', 'claim_proposals', 'commands'] as const) {
    const list = raw[field]
    if (list === undefined) continue
    if (!Array.isArray(list)) { reject(field, 'invalid_shape'); continue }
    if (field === 'commands' && !(ctx.node?.comboId === 'verify' && (ctx.node.nodeId === 'design' || ctx.node.nodeId === 'impl'))) { reject(field, 'commands_not_allowed'); continue }
    const kept = []
    for (const [index, item] of list.entries()) {
      // 超出上限的条目合并为一条（成员无视上限时被拒数组与应答正文不能无界，F016-CODE-044）。
      if (index >= LIMITS[field]) { reject(field, 'over_limit', index); break }
      if (!isObj(item) || !ITEM_OK[field](item)) reject(field, 'invalid_shape', index)
      else kept.push(item)
    }
    if (kept.length > 0) accepted[field] = kept
  }
  if (raw.failure_class !== undefined) {
    if (ctx.mode !== 'execute') reject('failure_class', 'failure_class_not_allowed')
    else if (!failureClassOk(raw.failure_class)) reject('failure_class', 'invalid_shape')
    else accepted.failure_class = raw.failure_class
  }
  return { accepted: accepted as HandoffEvidence, rejected }
}

const REASON_TEXT: Readonly<Record<EvidenceRejectionCode, string>> = {
  invalid_shape: '形状不合要求', commands_not_allowed: '只有验证设计 / 验证实现能给命令清单', failure_class_not_allowed: '只有执行派工能给失败分类', no_task: '独立 Room 不登记证据',
  over_limit: '超出条数上限，自此往后全部未接收',
}

/** 应答文本里关于 evidence 的说明（没有 evidence 时为空串，旧应答原样）。 */
export function evidenceNote(declared: DeclaredEvidence | undefined): string {
  if (declared === undefined) return ''
  const parts: string[] = []
  if (declared.rejected.length > 0) {
    parts.push(`evidence 以下条目未接收：${declared.rejected.map(r => `${r.field}${r.index === undefined ? '' : `[${String(r.index)}]`}（${REASON_TEXT[r.reason]}）`).join('；')}`)
  }
  if (Object.keys(declared.accepted).length > 0) parts.push('收下的 evidence 将在本轮结束后登记')
  return parts.length === 0 ? '' : `；${parts.join('；')}`
}
