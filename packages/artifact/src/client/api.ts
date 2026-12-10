/**
 * F015 T024 —— 资源视图的浏览器侧门面：把挂载后的 Typert Remote 命名空间收成类型化调用。
 *
 * - `remote.orkestArtifacts`：本插件（`list` / `revision` / `download` / `registerFromChange`）；
 * - `remote.orkestWorkspace`：Core 的工作区快照只读接口（`listChangeSets` / `diff` / `restorePreview` / `patch`）；
 * - `remote.orkestProjection`：Core 的任务列表与 Room 投影，只用来给派工起可读标签（可缺席）。
 * 全部只做类型导入（静默失效 #5）；unary 返回值被网关包成 `{ ok, value }`，这里解包；业务拒绝原样交给模型层呈现。
 * @module @qiaozhi/orkest-artifact/client/api
 */
import type { RestorePreviewFileView, WorkspaceChangeSet, WorkspaceFileDiff, WorkspaceReadRejection } from '@qiaozhi/orkest-contracts'

import type { ArtifactListView, RegisterFromChangeView, RevisionContentView, RevisionDownloadView } from '../types.ts'
import type { DispatchLabelSource } from './labels.ts'
import type { Query } from './resources-model.ts'

type Unary = (input: never) => Promise<unknown>
export type Namespace = Readonly<Record<string, Unary>>

/** 网关层失败或读接口被拒（含服务未就绪）；被拒时带拒绝码。 */
export class RemoteCallError extends Error {
  readonly code: string | undefined

  constructor(endpoint: string, detail: unknown) {
    super(`${endpoint}：${typeof detail === 'object' && detail !== null && 'message' in detail ? String((detail as { message: unknown }).message) : String(detail)}`)
    this.name = 'RemoteCallError'
    const code = typeof detail === 'object' && detail !== null ? (detail as { code?: unknown }).code : undefined
    this.code = typeof code === 'string' ? code : undefined
  }
}

/** 服务还在启动（`not_ready`）时的重试间隔。 */
export const NOT_READY_RETRY_MS = 2000

/**
 * 读取失败 → 分区状态（F015-CODE-016）：`not_ready`（插件激活中 / Core 启动中）不是错误——显示读取中、{@link NOT_READY_RETRY_MS}
 * 后重试；其它失败是出错态，由用户点重试。
 */
export function queryFailureOf(error: unknown): { readonly query: Exclude<Query<never>, { status: 'ready' }>; readonly retryMs?: number } {
  if (error instanceof RemoteCallError && error.code === 'not_ready') return { query: { status: 'loading' }, retryMs: NOT_READY_RETRY_MS }
  return { query: { status: 'error', message: error instanceof Error ? error.message : String(error) } }
}

function unwrap(endpoint: string, result: unknown): unknown {
  if (typeof result === 'object' && result !== null && 'ok' in result) {
    const r = result as { ok: boolean; value?: unknown; error?: unknown }
    if (r.ok && 'value' in r) return r.value
    if (!r.ok && 'error' in r) throw new RemoteCallError(endpoint, r.error)
  }
  return result
}

/** 业务拒绝（`{ ok: false, code, message }`）。 */
export function isRejection(value: unknown): value is { readonly ok: false; readonly code: string; readonly message: string } {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string'
}

async function call(ns: Namespace, namespace: string, method: string, input: unknown): Promise<unknown> {
  const fn = ns[method]
  if (fn === undefined) throw new RemoteCallError(`${namespace}.${method}`, '接口不存在（版本不匹配？）')
  return unwrap(`${namespace}.${method}`, await fn(input as never))
}

/** 读接口：拒绝即失败（`not_ready` 交给分区的读取中 + 重试，其余交给出错态；见 {@link queryFailureOf}）。 */
async function strict<T>(ns: Namespace, namespace: string, method: string, input: unknown): Promise<T> {
  const value = await call(ns, namespace, method, input)
  if (isRejection(value)) throw new RemoteCallError(`${namespace}.${method}`, value)
  return value as T
}

export interface ArtifactsApi {
  list(taskId: string): Promise<ArtifactListView>
  revision(taskId: string, ref: string): Promise<RevisionContentView>
  download(taskId: string, ref: string): Promise<RevisionDownloadView>
  register(input: { readonly taskId: string; readonly executionId: string; readonly path: string }): Promise<RegisterFromChangeView>
}

export function artifactsApiOf(ns: Namespace): ArtifactsApi {
  const N = 'orkestArtifacts'
  return {
    list: taskId => strict(ns, N, 'list', { taskId }),
    revision: (taskId, ref) => strict(ns, N, 'revision', { taskId, ref }),
    download: (taskId, ref) => strict(ns, N, 'download', { taskId, ref }),
    // 登记被拒（含 not_ready）是要当场说明的结果，不是读取失败。
    register: async input => {
      const value = await call(ns, N, 'registerFromChange', input)
      return (isRejection(value) ? { ok: false, code: value.code, message: value.message } : value) as RegisterFromChangeView
    },
  }
}

export type PatchResult = { readonly ok: true; readonly text: string } | WorkspaceReadRejection

export interface WorkspaceApi {
  listChangeSets(taskId: string): Promise<readonly WorkspaceChangeSet[]>
  diff(executionId: string, path: string): Promise<WorkspaceFileDiff | WorkspaceReadRejection>
  restorePreview(executionId: string, path: string): Promise<RestorePreviewFileView | WorkspaceReadRejection>
  patch(executionId: string, direction: 'forward' | 'reverse', paths?: readonly string[]): Promise<PatchResult>
}

function asReadRejection(value: { readonly code: string; readonly message: string; readonly largest?: WorkspaceReadRejection['largest'] }): WorkspaceReadRejection {
  return { ok: false, code: value.code as WorkspaceReadRejection['code'], message: value.message, ...(value.largest === undefined ? {} : { largest: value.largest }) }
}

export function workspaceApiOf(ns: Namespace): WorkspaceApi {
  const N = 'orkestWorkspace'
  return {
    listChangeSets: taskId => strict(ns, N, 'listChangeSets', { taskId }),
    diff: async (executionId, path) => {
      const v = await call(ns, N, 'diff', { executionId, path })
      return isRejection(v) ? asReadRejection(v) : v as WorkspaceFileDiff
    },
    restorePreview: async (executionId, path) => {
      const v = await call(ns, N, 'restorePreview', { executionId, paths: [path] })
      if (isRejection(v)) return asReadRejection(v)
      const hit = (v as readonly RestorePreviewFileView[]).find(f => f.path === path)
      return hit ?? asReadRejection({ code: 'path_not_in_change_set', message: `${path} 没有恢复预览` })
    },
    patch: async (executionId, direction, paths) => {
      const v = await call(ns, N, 'patch', paths === undefined ? { executionId, direction } : { executionId, direction, paths })
      return isRejection(v) ? asReadRejection(v) : v as PatchResult
    },
  }
}

/** 派工标签的来源：任务列表行的主 Room → Room 投影（派工与行为档案）。读不到返回 undefined（标签退回派工 id）。 */
export interface LabelsApi {
  labelSource(taskId: string): Promise<DispatchLabelSource | undefined>
}

export function labelsApiOf(projection: Namespace): LabelsApi {
  return {
    async labelSource(taskId) {
      try {
        const rows = await call(projection, 'orkestProjection', 'taskList', {})
        if (!Array.isArray(rows)) return undefined
        const roomId = (rows as readonly { readonly taskId: string; readonly roomId?: string }[]).find(r => r.taskId === taskId)?.roomId
        if (roomId === undefined) return undefined
        const view = await call(projection, 'orkestProjection', 'roomView', { roomId })
        if (isRejection(view)) return undefined
        return view as DispatchLabelSource
      } catch {
        return undefined
      }
    },
  }
}
