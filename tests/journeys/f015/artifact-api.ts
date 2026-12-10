/**
 * F015 旅程里**唯一**接触 Artifact 插件具体形状的地方（插件与旅程并行开发：形状以 design §3 / §4 为准，
 * 实现定稿后只改这里，不改旅程断言）。
 *
 * 测试轨对插件的期望（design §4「orkest-artifact 服务」、§3「插件 domain」）：
 * - 包名 `@qiaozhi/orkest-artifact`，导出 `apply(ctx)`；以同名 loader 条目装载（KNOWN_PLUGIN_CAPABILITIES 的 package）。
 * - Cordis 服务 `orkestArtifacts`：
 *   - `list(taskId)`：任务下的 Artifact（含各 revision 与回执）；
 *   - `resolve(ref, { purpose: 'read' | 'dispatch', taskId })`：`ready`（含已校验的正文）/ `not_found` / `out_of_scope` /
 *     `floating_rejected` / `missing` / `hash_mismatch` / `retired`；
 *   - `diffOf(ref, { taskId })`；`registerFromChange(executionId, path, title?)`。
 * - 引用 `artifact:<id>@<rev>`；revision 回执字段：execution_id、dispatch_id、相对路径、sha256、bytes、source
 *   （member_declared / user_registered）、content_origin（snapshot / capture）、snapshot_quality（ok / late / overlap / failed / none）、
 *   attachment_ref（dsh `FileAttachmentRef` 原样）。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'

export const ARTIFACT_PACKAGE = '@qiaozhi/orkest-artifact'
const REPO = join(import.meta.dirname, '../../..')

/**
 * 按包名解析，但只认**本检出**里的结果：git worktree 嵌在主检出目录下时，Node 的向上查找会落到主检出的 `node_modules`，
 * 测到的就不是本分支的代码。解析结果不在本检出内即视为没有。
 */
export function resolveInCheckout(specifier: string): string | undefined {
  try {
    const file = fileURLToPath(import.meta.resolve(specifier))
    return file.startsWith(`${REPO}${sep}`) ? file : undefined
  } catch { return undefined }
}

/** 插件模块：先按包名（根 package.json 依赖，限本检出），再按检出里的构建产物 / 源码；都没有 → 抛「未实现」（旅程挂红）。 */
export async function loadArtifactModule(): Promise<unknown> {
  const byName = resolveInCheckout(ARTIFACT_PACKAGE)
  if (byName !== undefined) return import(pathToFileURL(byName).href)
  for (const rel of ['packages/artifact/lib/index.js', 'packages/artifact/src/index.ts']) {
    const file = join(REPO, rel)
    if (existsSync(file)) return import(pathToFileURL(file).href)
  }
  throw new Error(`未实现：本检出里没有 Artifact 插件 ${ARTIFACT_PACKAGE}（承接 T020–T023；${REPO}）`)
}

export interface RevisionView {
  readonly artifactId: string
  readonly rev: number
  /** `artifact:<id>@<rev>`。 */
  readonly ref: string
  readonly path: string
  /** 小写 hex（去掉 `sha256:` 前缀）。 */
  readonly sha256: string
  readonly bytes: number
  readonly execution_id: string
  readonly dispatch_id: string
  readonly source: string
  readonly content_origin: string
  readonly snapshot_quality: string
  readonly attachment_ref?: { readonly attachmentId: string; readonly name: string; readonly bytes: number }
  readonly raw: Record<string, unknown>
}

export interface ArtifactView {
  readonly id: string
  readonly task_id: string
  readonly source_path: string
  readonly current_revision: number
  readonly revisions: readonly RevisionView[]
}

interface ArtifactsService {
  list(taskId: string): Promise<unknown>
  resolve(ref: string, opts: { purpose: 'read' | 'dispatch'; taskId: string }): Promise<unknown>
}

function service(ctx: Context): ArtifactsService {
  const svc = ctx.get('orkestArtifacts' as never) as ArtifactsService | undefined
  assert.ok(svc !== undefined, '未实现：宿主里没有 orkestArtifacts 服务（Artifact 插件未装载或未就绪）')
  return svc
}

const hex = (v: unknown): string => String(v ?? '').replace(/^sha256:/u, '')
const str = (v: unknown): string => (typeof v === 'string' ? v : String(v ?? ''))

function revisionOf(artifactId: string, fallbackPath: string, r: Record<string, unknown>): RevisionView {
  const rev = Number(r.rev ?? r.revision)
  return {
    artifactId, rev, ref: str(r.ref ?? `artifact:${artifactId}@${rev}`),
    path: str(r.path ?? r.source_path ?? r.relative_path ?? fallbackPath),
    sha256: hex(r.sha256), bytes: Number(r.bytes),
    execution_id: str(r.execution_id), dispatch_id: str(r.dispatch_id),
    source: str(r.source), content_origin: str(r.content_origin), snapshot_quality: str(r.snapshot_quality),
    ...(typeof r.attachment_ref === 'object' && r.attachment_ref !== null ? { attachment_ref: r.attachment_ref as RevisionView['attachment_ref'] & object } : {}),
    raw: r,
  }
}

/** 任务下的 Artifact 与各 revision（按 rev 升序）。 */
export async function listArtifacts(ctx: Context, taskId: string): Promise<readonly ArtifactView[]> {
  const out = await service(ctx).list(taskId)
  const items = (Array.isArray(out) ? out : (out as { artifacts?: unknown[] } | undefined)?.artifacts) as Record<string, unknown>[] | undefined
  assert.ok(Array.isArray(items), `orkestArtifacts.list 返回 Artifact 列表：${JSON.stringify(out)}`)
  return items.map(item => {
    // 插件实际形状：`{ artifacts: [{ artifact, revisions }] }`（T020–T023 定稿）；兼容 Artifact 自带 revisions 的形状。
    const a = (typeof item.artifact === 'object' && item.artifact !== null ? { ...(item.artifact as Record<string, unknown>), revisions: item.revisions } : item) as Record<string, unknown>
    const id = str(a.id)
    const sourcePath = str(a.source_path ?? a.path)
    const revs = (Array.isArray(a.revisions) ? a.revisions : []) as Record<string, unknown>[]
    return {
      id, task_id: str(a.task_id), source_path: sourcePath, current_revision: Number(a.current_revision),
      revisions: revs.map(r => revisionOf(id, sourcePath, r)).sort((x, y) => x.rev - y.rev),
    }
  })
}

export async function onlyArtifact(ctx: Context, taskId: string, path: string): Promise<ArtifactView> {
  const all = (await listArtifacts(ctx, taskId)).filter(a => a.source_path === path)
  assert.equal(all.length, 1, `任务下 ${path} 恰有一个 Artifact（确定性 id，同路径不建第二个）`)
  return all[0]!
}

/**
 * 「第 n 个 revision 已登记完成」：revision 数与 Artifact 指针都到 n。插件按设计先写 Revision、再推进指针（design §5），
 * 只等 revision 数会落在两次写之间，读到指针还是旧值（J2 / J3 偶发失败的原因）。
 */
export function settledAt(art: ArtifactView | undefined, n: number): boolean {
  return art !== undefined && art.revisions.length === n && art.current_revision === n
}

export interface ResolveView { readonly status: string; readonly content?: string; readonly raw: unknown }

/** 解析引用；`content` 只在 `ready` 时出现（已校验 sha256 的正文，按 UTF-8 解码）。 */
export async function resolveRef(ctx: Context, ref: string, opts: { purpose: 'read' | 'dispatch'; taskId: string }): Promise<ResolveView> {
  const r = await service(ctx).resolve(ref, opts) as Record<string, unknown>
  const status = str(r.status ?? r.code ?? (r.ok === true ? 'ready' : undefined))
  const body = r.bytes ?? r.content ?? r.text ?? (r.revision as Record<string, unknown> | undefined)?.content
  const content = body === undefined ? undefined : typeof body === 'string' ? body : Buffer.from(body as Uint8Array).toString('utf8')
  return { status, ...(content === undefined ? {} : { content }), raw: r }
}

/** attachments 本机对象文件（DQ-003：`$DSH_HOME/attachments/v1/file-objects/<2>/<64 hex>`），篡改用。 */
export function attachmentObjectPath(home: string, sha256: string): string {
  return join(home, 'attachments', 'v1', 'file-objects', sha256.slice(0, 2), sha256)
}
