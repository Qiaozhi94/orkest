/**
 * F015 T024 —— 资源视图的状态映射与文案（插件交互稿 `ui/tests/orkest-artifact/` AV-01–AV-10；组件 VS-39–VS-43）。
 *
 * 纯函数：输入是 Core `orkestWorkspace` 的变更集 / 差异 / 恢复预览与本插件 Remote 的产出列表，输出是组件直接排版的视图值。
 * 两部分各有 loading / empty / error（UX-001）；异常态一律有一句明确文案，不留空白；按钮主文案不暗示写回（UX-002）。
 * @module @qiaozhi/orkest-artifact/client/resources-model
 */
import type {
  RestorePreviewFileView, WorkspaceChangedFile, WorkspaceChangeSet, WorkspaceFileDiff, WorkspaceReadRejection,
} from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus } from '@qiaozhi/orkest-contracts/client'

import type { ArtifactListView, ArtifactView, RegisterFromChangeView, RevisionContentView, RevisionUnreadable, RevisionView, UnregisteredView } from '../types.ts'
import { bytesText, COPY } from './copy.ts'
import { hunkRowsOf } from './hunk-model.ts'
import type { HunkRow } from './hunk-model.ts'
import { clockText, groupMetaOf, isRunning } from './labels.ts'
import type { LabelOf } from './labels.ts'

/** 一次读取的状态（分区与差异共用）。 */
export type Query<T> = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'ready'; readonly value: T }

export type PartState = 'loading' | 'empty' | 'error' | 'ready'

export interface PartView {
  readonly state: PartState
  readonly title: string
  readonly note?: string
  readonly count?: number
  readonly loadingText: string
  readonly emptyText: string
  readonly errorTitle: string
  readonly errorText: string
}

/** 有可比的前后快照（正常 / 重启补拍）。只有这两种组列文件、给导出。 */
export const hasSnapshot = (set: WorkspaceChangeSet): boolean => set.state === 'ok' || set.state === 'late'

export function changesPartOf(q: Query<readonly WorkspaceChangeSet[]>): PartView {
  const base = { title: COPY.changes.title, loadingText: COPY.changes.loading, emptyText: COPY.changes.empty, errorTitle: COPY.changes.errorTitle, errorText: COPY.changes.errorText }
  if (q.status !== 'ready') return { ...base, state: q.status, note: COPY.manualEdits }
  if (q.value.length === 0) return { ...base, state: 'empty', note: COPY.manualEdits }
  const reasons = new Set(q.value.map(s => (s.state === 'skipped_not_git' ? s.skip_reason ?? 'no_repo' : '')))
  const only = reasons.size === 1 ? [...reasons][0] : undefined
  const note = only === 'no_repo' || only === 'git_unavailable' ? COPY.snapshot[only] : COPY.manualEdits
  return { ...base, state: 'ready', note, count: q.value.length }
}

/** @param rejectedCount - 可见的未登记交付件条数（只有它们时也不是空态）。 */
export function outputsPartOf(q: Query<ArtifactListView>, rejectedCount: number): PartView {
  const base = { title: COPY.outputs.title, loadingText: COPY.outputs.loading, emptyText: COPY.outputs.empty, errorTitle: COPY.outputs.errorTitle, errorText: COPY.outputs.errorText }
  if (q.status !== 'ready') return { ...base, state: q.status }
  const empty = q.value.artifacts.length === 0 && q.value.unregistered.length === 0 && rejectedCount === 0
  return { ...base, state: empty ? 'empty' : 'ready', count: q.value.artifacts.length }
}

export type ActionKind = 'patch' | 'reverse-patch' | 'preview' | 'register' | 'restore-export' | 'restore-close' | 'download'

export interface ActionView {
  readonly action: ActionKind
  readonly label: string
  /** 层二置灰：可见、可聚焦，点了给原因（不用 disabled 吞掉点击）。 */
  readonly disabledReason?: string
}

export type TagKind = 'info' | 'skipped' | 'failed' | 'overlap' | 'late' | 'patch'

export interface GroupTag { readonly kind: TagKind; readonly text: string }

export interface FileView {
  readonly path: string
  /** 重命名显示「旧 → 新」。 */
  readonly name: string
  readonly status: WorkspaceChangedFile['status']
  readonly statusText: string
  readonly counts?: { readonly add: number; readonly del: number }
  readonly flag?: string
  readonly actions: readonly ActionView[]
}

export interface ChangeGroupView {
  readonly dispatchId: string
  readonly executionId: string
  readonly title: string
  readonly meta: string
  readonly snapshotState: WorkspaceChangeSet['state'] | 'running'
  readonly tags: readonly GroupTag[]
  readonly actions: readonly ActionView[]
  readonly files: readonly FileView[]
  readonly outside: readonly FileView[]
}

function snapshotTagOf(set: WorkspaceChangeSet): GroupTag | undefined {
  if (set.state === 'skipped_not_git') return { kind: 'skipped', text: COPY.snapshot[set.skip_reason ?? 'no_repo'] }
  if (set.state === 'failed') return { kind: 'failed', text: COPY.snapshot.failed(set.failure?.phase ?? 'after', set.failure?.code ?? 'git_failed') }
  if (set.state === 'not_delivered') return { kind: 'skipped', text: COPY.snapshot.not_delivered(COPY.undelivered(set.failure?.code)) }
  if (isRunning(set)) return { kind: 'info', text: COPY.snapshot.running }
  return undefined
}

/** 工作区外的改动（清单路径相对工作区：工作区外以 `../` 开头并带 `outsideWorkspace`；F015-CODE-002）。 */
const isOutside = (f: WorkspaceChangedFile): boolean => f.outsideWorkspace === true || f.path === '..' || f.path.startsWith('../')

function registerRefusalOf(f: WorkspaceChangedFile): string | undefined {
  if (isOutside(f)) return COPY.registerOutside
  return f.status === 'deleted' ? COPY.registerDeleted : undefined
}

function fileViewOf(f: WorkspaceChangedFile): FileView {
  const refusal = registerRefusalOf(f)
  const actions: ActionView[] = [
    { action: 'preview', label: COPY.actions.preview },
    { action: 'register', label: COPY.actions.register, ...(refusal === undefined ? {} : { disabledReason: refusal }) },
  ]
  const flag = f.binary === true ? COPY.flag.binary : f.oversized === true ? COPY.flag.oversized : undefined
  return {
    path: f.path, name: f.status === 'renamed' && f.oldPath !== undefined ? `${f.oldPath} → ${f.path}` : f.path,
    status: f.status, statusText: COPY.status[f.status], actions,
    ...(flag === undefined ? { counts: { add: f.added, del: f.deleted } } : { flag }),
  }
}

/** @param patchTooLarge - 点过导出、结果为补丁过大时的标注（{@link patchTooLargeText}）。 */
export function changeGroupOf(set: WorkspaceChangeSet, labelOf: LabelOf, now: Date, patchTooLarge?: string): ChangeGroupView {
  const label = labelOf(set.dispatch_id)
  const tags: GroupTag[] = []
  const st = snapshotTagOf(set)
  if (st !== undefined) tags.push(st)
  const snap = hasSnapshot(set)
  if (snap && set.overlaps.length > 0) tags.push({ kind: 'overlap', text: COPY.tag.overlap(set.overlaps.map(d => labelOf(d).ref)) })
  if (set.state === 'late') tags.push({ kind: 'late', text: COPY.tag.late })
  if (patchTooLarge !== undefined) tags.push({ kind: 'patch', text: patchTooLarge })
  const files = snap ? set.files : []
  return {
    dispatchId: set.dispatch_id, executionId: set.execution_id, title: label.title, meta: groupMetaOf(set, label, now),
    snapshotState: isRunning(set) ? 'running' : set.state, tags,
    actions: snap ? [{ action: 'patch', label: COPY.actions.patch }, { action: 'reverse-patch', label: COPY.actions.reversePatch }] : [],
    files: files.filter(f => !isOutside(f)).map(fileViewOf),
    outside: files.filter(isOutside).map(fileViewOf),
  }
}

export type DiffBody =
  | { readonly kind: 'hunks'; readonly rows: readonly HunkRow[]; readonly text?: undefined }
  | { readonly kind: 'notice'; readonly notice: 'binary' | 'oversized' | 'snapshot_incomplete' | 'error'; readonly text: string }

const READ_REJECTED: Readonly<Record<string, string>> = {
  path_not_in_change_set: '这个文件不在本次派工的变更清单里',
  execution_not_found: '找不到这次派工的执行记录',
  no_snapshot: '这次派工没有可比的快照',
  too_large: COPY.diff.oversized,
  snapshot_incomplete: COPY.diff.incomplete,
}

export function diffBodyOf(diff: WorkspaceFileDiff | WorkspaceReadRejection): DiffBody {
  if ('ok' in diff) {
    if (diff.code === 'snapshot_incomplete') return { kind: 'notice', notice: 'snapshot_incomplete', text: COPY.diff.incomplete }
    return { kind: 'notice', notice: 'error', text: READ_REJECTED[diff.code] ?? `差异暂时读不出来：${diff.message}` }
  }
  if (diff.kind === 'binary') return { kind: 'notice', notice: 'binary', text: COPY.diff.binary }
  if (diff.kind === 'oversized') return { kind: 'notice', notice: 'oversized', text: COPY.diff.oversized }
  if (diff.kind === 'snapshot_incomplete') return { kind: 'notice', notice: 'snapshot_incomplete', text: COPY.diff.incomplete }
  return { kind: 'hunks', rows: hunkRowsOf(diff.hunks) }
}

export interface RestoreView {
  readonly path: string
  readonly title: string
  readonly sub: string
  readonly warning: { readonly kind: 'modified' | 'none'; readonly text: string }
  readonly body: DiffBody
  readonly note: string
  readonly actions: readonly ActionView[]
}

/** 恢复预览（当前工作区 → 派工前）：只预览与导出，绝不写回工作区。 */
export function restoreViewOf(r: RestorePreviewFileView): RestoreView {
  return {
    path: r.path, title: COPY.restore.title(r.path), sub: COPY.restore.sub,
    warning: r.modifiedSinceAfter ? { kind: 'modified', text: COPY.restore.modified } : { kind: 'none', text: COPY.restore.unchanged },
    body: diffBodyOf(r.diff), note: COPY.restore.note,
    actions: [{ action: 'restore-export', label: COPY.restore.exportFile }, { action: 'restore-close', label: COPY.restore.close }],
  }
}

/** 视图里出现的全部按钮主文案（UX-002 的守门清单）。 */
export function allButtonLabels(): string[] {
  return [...Object.values(COPY.actions), COPY.restore.exportFile, COPY.restore.close, COPY.retry]
}

/** 补丁过大：列最大的几个文件让用户按文件导出；浏览器上限（8 MiB）的拒绝没有清单，原样给出说明。 */
export function patchTooLargeText(r: WorkspaceReadRejection): string {
  if (r.largest === undefined || r.largest.length === 0) return r.message
  return COPY.patchTooLarge(r.largest.map(f => `${f.path}（${bytesText(f.bytes)}）`))
}

export interface RevisionRowView {
  readonly key: string
  readonly rev: number
  readonly current: boolean
  readonly line: string
  readonly revision: RevisionView
}

/** 一个 Artifact 的 revision 行：新的在前、只有最大 rev 标「当前」。 */
export function revisionRowsOf(artifact: ArtifactView, labelOf: LabelOf, now: Date): RevisionRowView[] {
  const max = Math.max(0, ...artifact.revisions.map(r => r.rev))
  return [...artifact.revisions].sort((a, b) => b.rev - a.rev).map(r => ({
    key: `${artifact.id}@${String(r.rev)}`, rev: r.rev, current: r.rev === max, revision: r,
    line: `r${String(r.rev)} · ${clockText(r.createdAt, now)} · ${COPY.receipt.source[r.source]} · ${labelOf(r.dispatchId).full}`,
  }))
}

/** F056-CODE-025：仅当已展开的 revision 中包含非最新版（历史版本）时返回 true；仅展开当前最新版返回 false。 */
export function hasHistoricalRevisionOpen(artifacts: readonly ArtifactView[], openRevisions: ReadonlySet<string>): boolean {
  if (openRevisions.size === 0) return false
  for (const a of artifacts) {
    const max = Math.max(0, ...a.revisions.map(r => r.rev))
    for (const r of a.revisions) {
      if (r.rev < max && openRevisions.has(`${a.id}@${String(r.rev)}`)) return true
    }
  }
  return false
}

/** F056-CODE-025：历史版本或变更差异任一展开时展示不可引用提示；仅展开当前最新版不误显示。 */
export function shouldShowQuoteBlockedNotice(input: { readonly hasHistoricalRevision: boolean; readonly openDiffCount: number }): boolean {
  return input.hasHistoricalRevision || input.openDiffCount > 0
}

export interface DiffEndpoints {
  readonly base: string
  readonly target: string
  readonly baseRevisionId?: string
  readonly targetRevisionId?: string
  readonly baseRev?: number
  readonly targetRev?: number
}

/**
 * F056-CODE-025：变更差异两端身份描述。
 * 当变更路径命中多版本产出（如 r1 → r2）时，显式携带两端 revision 序号与 outputRefId；否则退回派工前基线快照与目标执行。
 */
export function diffEndpointsOf(
  set: Pick<WorkspaceChangeSet, 'dispatch_id' | 'execution_id' | 'state'>,
  dispatchLabel: string,
  artifact?: Pick<ArtifactView, 'path' | 'revisions'>,
): DiffEndpoints {
  const revs = artifact === undefined ? [] : [...artifact.revisions].sort((a, b) => a.rev - b.rev)
  const targetRev = revs.find(r => r.executionId === set.execution_id || r.dispatchId === set.dispatch_id)
  const prevRev = targetRev === undefined ? undefined : [...revs].reverse().find(r => r.rev < targetRev.rev)
  const baseFallback = set.state === 'ok' ? '派工前基线快照' : `派工前基准（${set.state}）`
  const base = prevRev === undefined ? baseFallback : `r${String(prevRev.rev)} (${prevRev.outputRefId}) · ${baseFallback}`
  const target = targetRev === undefined
    ? `${dispatchLabel} · 执行 ${set.execution_id}`
    : `r${String(targetRev.rev)} (${targetRev.outputRefId}) · ${dispatchLabel} · 执行 ${set.execution_id}`
  return {
    base,
    target,
    ...(prevRev === undefined ? {} : { baseRevisionId: prevRev.outputRefId, baseRev: prevRev.rev }),
    ...(targetRev === undefined ? {} : { targetRevisionId: targetRev.outputRefId, targetRev: targetRev.rev }),
  }
}

export interface ReceiptRow {
  readonly key: keyof typeof COPY.receipt.fields | 'same'
  readonly label: string
  readonly value: string
  /** 非正常标注（未经快照 / 质量不是正常）。 */
  readonly flag: boolean
  readonly code?: boolean
  readonly title?: string
}

export function receiptRowsOf(rev: RevisionView, ctx: { readonly dispatchLabel: string; readonly overlapWith: string }): ReceiptRow[] {
  const F = COPY.receipt.fields
  const quality = rev.snapshotQuality === 'overlap' ? COPY.receipt.quality.overlap(ctx.overlapWith || '其它派工') : COPY.receipt.quality[rev.snapshotQuality]()
  const rows: ReceiptRow[] = [
    { key: 'execution', label: F.execution, value: rev.executionId, flag: false, code: true },
    { key: 'dispatch', label: F.dispatch, value: ctx.dispatchLabel, flag: false },
    { key: 'path', label: F.path, value: rev.path, flag: false, code: true },
    { key: 'sha256', label: F.sha256, value: rev.sha256.slice(0, 12), flag: false, code: true, title: rev.sha256 },
    { key: 'bytes', label: F.bytes, value: `${rev.bytes.toLocaleString('en-US')}（${bytesText(rev.bytes)}）`, flag: false },
    { key: 'source', label: F.source, value: COPY.receipt.source[rev.source], flag: false },
    { key: 'origin', label: F.origin, value: COPY.receipt.origin[rev.contentOrigin], flag: rev.contentOrigin === 'capture' },
    { key: 'quality', label: F.quality, value: quality, flag: rev.snapshotQuality !== 'ok' },
  ]
  if (rev.sameAsRev !== undefined) rows.push({ key: 'same', label: '', value: COPY.receipt.sameAs(rev.sameAsRev), flag: false })
  return rows
}

export type ContentView =
  | { readonly kind: 'text' | 'markdown'; readonly text: string; readonly download: true; readonly note?: string }
  | { readonly kind: 'meta'; readonly text: string; readonly download: true; readonly note?: undefined }
  | { readonly kind: 'unreadable'; readonly unreadable: RevisionUnreadable; readonly text: string; readonly download: false; readonly note?: undefined }

const UNREADABLE_TEXT: Readonly<Record<RevisionUnreadable, string>> = {
  missing: COPY.unreadable.missing, hash_mismatch: COPY.unreadable.hash_mismatch,
  not_found: '这个 revision 已不存在', out_of_scope: '这个产出不属于当前任务', retired: '这个产出已退役', floating_rejected: '引用缺少 revision',
}

/** 正文：读完并校验之后才有；读不出只给原因，没有正文、没有下载。 */
export function contentViewOf(c: RevisionContentView): ContentView {
  if (c.status !== 'ready') return { kind: 'unreadable', unreadable: c.status, text: UNREADABLE_TEXT[c.status], download: false }
  if (c.kind === 'binary') return { kind: 'meta', text: COPY.contentMetaOnly, download: true }
  return c.truncated ? { kind: c.kind, text: c.text, download: true, note: COPY.contentTruncated } : { kind: c.kind, text: c.text, download: true }
}

export interface RejectedNote { readonly key: string; readonly path: string; readonly text: string }

/** 未登记的交付件：Core 结算时拒绝的（变更集的 `declared_results`）与插件侧未登记的，都可见（不静默丢弃）。 */
export function rejectedNotesOf(sets: readonly WorkspaceChangeSet[], unregistered: readonly UnregisteredView[], labelOf: LabelOf): RejectedNote[] {
  const out: RejectedNote[] = []
  for (const s of sets) {
    for (const r of s.declared_results ?? []) {
      if (r.rejected === undefined) continue
      out.push({ key: `${s.execution_id}:${r.path}`, path: r.path, text: `${r.path} · ${COPY.rejected(r.rejected)} · ${labelOf(s.dispatch_id).full}` })
    }
  }
  for (const u of unregistered) out.push({ key: `${u.executionId}:${u.path}`, path: u.path, text: `${u.path} · ${COPY.rejected(u.reason)} · ${labelOf(u.dispatchId).full}` })
  return out
}

const REGISTER_REJECTED: Readonly<Record<string, string>> = {
  path_not_in_change_set: '这个文件不在本次派工的派工后快照里（或已被删除）',
  execution_not_found: '这次派工不属于当前任务',
  no_snapshot: '这次派工没有派工后快照',
  snapshot_incomplete: COPY.diff.incomplete,
  too_large: '文件超过 64 MiB',
  unavailable: 'Orkest 暂时不可用，稍后重试',
  not_ready: '产出服务还在启动，稍后重试',
  outside_workspace: COPY.registerOutside,
}

/** 登记为产出之后的一句提示；成功（含幂等返回）定位到该 revision。 */
export function registerNoticeOf(r: RegisterFromChangeView): { readonly text: string; readonly focus?: TaskViewFocus } {
  if (!r.ok) return { text: `没有登记：${REGISTER_REJECTED[r.code] ?? r.message}` }
  const name = `${r.revision.title} r${String(r.revision.rev)}`
  const focus: TaskViewFocus = { kind: 'output', outputRefId: r.revision.outputRefId }
  return r.created
    ? { text: `已登记为产出：${name}`, focus }
    : { text: `已登记过：${name}`, focus }
}
