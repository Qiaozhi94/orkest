/**
 * F016 T023 — Finding 锚点解析（spec `FR-005`；design §4「Finding 锚点与 hunk hash」「成员拿到标识的来源」）。
 *
 * 成员只能照抄协作元信息里出现过的 `artifact:<id>@<rev>`（对象派工的产出，T041）；只给路径时按对象派工 OutputRef 的
 * `source_path`（工作区相对）匹配，旧记录缺 `source_path` 时对其 `resolve` 取 revision 路径。hunk hash 不由成员提供：插件在
 * `diffOf` 的 hunk 里找唯一覆盖所给行的那个，按 `sha256(path + '\n' + hunk.lines.join('\n'))` 前 16 位自算（不含行号，平移不变，
 * F021 重定位用）。Artifact 的服务形状是本地结构类型（插件之间不 value-import，#5）；能力不在时先按 availability 判。
 */
import { createHash } from 'node:crypto'
import { posix } from 'node:path'

import type { CapabilityDispatchView, EvidenceFindingInput, PluginCapabilityState, WorkspaceDiffHunk, WorkspaceFileDiff } from '@qiaozhi/orkest-contracts'

import type { AnchorResolver } from './findings.ts'
import type { FindingAnchor } from './schema.ts'

type ResolveFailure = 'not_found' | 'out_of_scope' | 'floating_rejected' | 'retired' | 'missing' | 'hash_mismatch'

/** `orkestArtifacts` 的最小面（F015 design §4；形状经实现方确认）。 */
export interface ArtifactsLike {
  resolve(ref: string, opts: { readonly purpose: 'dispatch'; readonly taskId: string }): Promise<
    | { readonly status: 'ready'; readonly ref: string; readonly revision: { readonly path: string }; readonly content: Uint8Array }
    | { readonly status: ResolveFailure; readonly message: string }>
  diffOf(ref: string, opts: { readonly taskId: string }): Promise<
    | { readonly status: 'ok'; readonly ref: string; readonly diff: WorkspaceFileDiff | { readonly kind: 'no_baseline' } }
    | { readonly status: Exclude<ResolveFailure, 'missing' | 'hash_mismatch'>; readonly message: string }
    | { readonly status: 'unavailable'; readonly code: string; readonly message: string }>
}

export interface AnchorDeps {
  /** Artifact 能力的 availability（`orkestCapabilities`）。 */
  readonly artifactState: () => PluginCapabilityState
  /** 现取 `orkestArtifacts`（插件停用时不在）。 */
  readonly artifacts: () => ArtifactsLike | undefined
  readonly dispatchView: (dispatchId: string) => Promise<CapabilityDispatchView | undefined>
}

type Raw = Pick<EvidenceFindingInput, 'artifact' | 'path' | 'lines'>
const none = (reason: Extract<FindingAnchor, { kind: 'none' }>['reason']): FindingAnchor => ({ kind: 'none', reason })

export function hunkHashOf(path: string, hunk: Pick<WorkspaceDiffHunk, 'lines'> & Partial<WorkspaceDiffHunk>): string {
  return createHash('sha256').update(`${path}\n${hunk.lines.join('\n')}`).digest('hex').slice(0, 16)
}

const normPath = (p: string): string => posix.normalize(p.replaceAll('\\', '/')).replace(/^\.\//u, '')

function lineCount(content: Uint8Array): number {
  const text = new TextDecoder().decode(content)
  if (text.length === 0) return 0
  const parts = text.split('\n')
  return text.endsWith('\n') ? parts.length - 1 : parts.length
}

function coveringHunk(hunks: readonly WorkspaceDiffHunk[], side: 'old' | 'new', start: number, end: number): WorkspaceDiffHunk | undefined {
  const covering = hunks.filter(h => {
    const [from, count] = side === 'new' ? [h.newStart, h.newLines] : [h.oldStart, h.oldLines]
    return count > 0 && start >= from && end <= from + count - 1
  })
  return covering.length === 1 ? covering[0] : undefined
}

export function createAnchorResolver(deps: AnchorDeps): AnchorResolver {
  /**
   * 只给路径：对象派工的产出里找来源路径相同的那个；有多个时取 revision 最高的（F016-CODE-034）。F015 现状下一个派工同一路径
   * 至多一个 OutputRef（执行 id 由派工派生、revision 幂等键 `<execution_id>:<path>`），这里不依赖该前提，也不依赖列出顺序。
   */
  async function refByPath(path: string, ctx: Parameters<AnchorResolver>[1], artifacts: ArtifactsLike): Promise<string | undefined> {
    const subjectId = ctx.dispatch.subjectDispatchId
    const subject = subjectId === undefined ? undefined : await deps.dispatchView(subjectId)
    const want = normPath(path)
    let best: { readonly ref: string; readonly rev: number } | undefined
    for (const o of subject?.outputRefs ?? []) {
      if (o.sourcePath !== undefined) {
        if (normPath(o.sourcePath) !== want) continue
      } else {
        const r = await artifacts.resolve(o.targetRef, { purpose: 'dispatch', taskId: ctx.taskId })
        if (r.status !== 'ready' || normPath(r.revision.path) !== want) continue
      }
      const rev = Number(/@([1-9][0-9]*)$/u.exec(o.targetRef)?.[1] ?? 0)
      if (best === undefined || rev > best.rev) best = { ref: o.targetRef, rev }
    }
    return best?.ref
  }

  return async (raw: Raw, ctx) => {
    if (raw.artifact === undefined && raw.path === undefined) return none('no_artifact')
    const state = deps.artifactState()
    if (state === 'incompatible') return none('incompatible')
    const artifacts = deps.artifacts()
    if (artifacts === undefined || (state !== 'available' && state !== 'degraded')) return none('artifact_unavailable')
    const ref = raw.artifact ?? await refByPath(raw.path as string, ctx, artifacts)
    if (ref === undefined) return none('no_artifact')
    const resolved = await artifacts.resolve(ref, { purpose: 'dispatch', taskId: ctx.taskId })
    if (resolved.status !== 'ready') return none(resolved.status === 'floating_rejected' ? 'floating_ref' : resolved.status)
    const artifact = resolved.ref as `artifact:${string}@${number}`
    const path = resolved.revision.path
    const total = lineCount(resolved.content)
    const lines = raw.lines
    if (lines === undefined) return total === 0 ? none('lines_out_of_range') : { kind: 'lines', artifact, path, lines: { side: 'new', start: 1, end: total } }
    const side = lines.side ?? 'new'
    if (lines.start > lines.end) return none('lines_out_of_range')
    const diff = await artifacts.diffOf(artifact, { taskId: ctx.taskId })
    if (diff.status === 'unavailable') return none('artifact_unavailable')
    if (diff.status !== 'ok') return none(diff.status === 'floating_rejected' ? 'floating_ref' : diff.status)
    if (diff.diff.kind === 'text') {
      const hunk = coveringHunk(diff.diff.hunks, side, lines.start, lines.end)
      if (hunk !== undefined) return { kind: 'hunk', artifact, path, hunkHash: hunkHashOf(path, hunk), lines: { side, start: lines.start, end: lines.end } }
    }
    // 行范围锚点只针对 revision 正文（新侧）。
    if (side === 'old' || lines.end > total) return none('lines_out_of_range')
    return { kind: 'lines', artifact, path, lines: { side: 'new', start: lines.start, end: lines.end } }
  }
}
