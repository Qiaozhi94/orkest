/**
 * F015 T024 —— `orkestArtifacts` 浏览器 Remote 的边界类型（design §4「orkest-artifact 服务」的浏览器读接口）。
 *
 * Typert 生成器要求 Remote 方法的入参 / 返回类型从包的**非根**公开类型子路径导出（F003 T041 配方第 4 条），故单列本文件
 * （`./types`）。浏览器侧只做 type-only import（静默失效 #5）。字段是浏览器视图的投影，不是落盘形状：落盘形状见 `schema.ts`。
 * @module @qiaozhi/orkest-artifact/types
 */

/** 回执里的登记来源。 */
export type RevisionSourceView = 'member_declared' | 'user_registered'
/** 回执里的内容来源：后快照树 / 终态时当场读盘落存（「未经快照」）。 */
export type ContentOriginView = 'snapshot' | 'capture'
/** 回执里冻结的快照质量。 */
export type SnapshotQualityView = 'ok' | 'late' | 'overlap' | 'failed' | 'none'

/** 一个 revision 的回执投影（资源视图「产出」区的一行）。 */
export interface RevisionView {
  readonly artifactId: string
  readonly rev: number
  /** 持久引用 `artifact:<id>@<rev>`。 */
  readonly ref: string
  /** Core OutputRef 的 id（由持久引用确定性派生）：`task.view` 的 `focus.outputRefId` 按它定位。 */
  readonly outputRefId: string
  readonly title: string
  readonly path: string
  readonly createdAt: string
  readonly source: RevisionSourceView
  readonly contentOrigin: ContentOriginView
  readonly snapshotQuality: SnapshotQualityView
  readonly sameAsRev?: number
  readonly sha256: string
  readonly bytes: number
  readonly executionId: string
  readonly dispatchId: string
}

/** 一个 Artifact（一个（任务, 路径）一组），revision 新的在前。 */
export interface ArtifactView {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly state: 'active' | 'retired'
  readonly currentRevision: number
  readonly revisions: readonly RevisionView[]
}

/** 插件侧「未登记」的交付件（确定性失败：存储损坏 / 内容不符 / 后快照里读不到）。 */
export interface UnregisteredView {
  readonly path: string
  readonly reason: 'store_corrupt' | 'content_mismatch' | 'not_readable'
  readonly detail?: string
  readonly executionId: string
  readonly dispatchId: string
  readonly createdAt: string
}

export interface ArtifactListView {
  readonly artifacts: readonly ArtifactView[]
  readonly unregistered: readonly UnregisteredView[]
}

/** 插件服务尚未就绪（插件激活中、存储域未打开）。 */
export interface ArtifactsNotReady {
  readonly ok: false
  readonly code: 'not_ready'
  readonly message: string
}

/** revision 正文读不出的原因（`missing` / `hash_mismatch` 为数据损坏；其余为引用问题）。 */
export type RevisionUnreadable = 'missing' | 'hash_mismatch' | 'not_found' | 'out_of_scope' | 'retired' | 'floating_rejected'

/** revision 正文：**读完并校验 sha256 之后**才交出；失败一律不带内容。 */
export type RevisionContentView =
  | { readonly status: 'ready'; readonly ref: string; readonly kind: 'text' | 'markdown'; readonly text: string; readonly truncated: boolean; readonly bytes: number }
  | { readonly status: 'ready'; readonly ref: string; readonly kind: 'binary'; readonly bytes: number }
  | { readonly status: RevisionUnreadable; readonly message: string }

/** 下载：校验后的字节（base64）；超过浏览器上限返回 `too_large`。 */
export type RevisionDownloadView =
  | { readonly status: 'ready'; readonly ref: string; readonly name: string; readonly base64: string; readonly bytes: number }
  | { readonly status: RevisionUnreadable | 'too_large'; readonly message: string }

/** 「登记为产出」的结果（被拒原因原样带回，界面当场说明）。 */
export type RegisterFromChangeView =
  | { readonly ok: true; readonly created: boolean; readonly revision: RevisionView }
  | { readonly ok: false; readonly code: string; readonly message: string }
