/**
 * F043（`FR-001` / `FR-003` / `FR-005` / `FR-009`；design §2）—— 作用域的工作目录：交付、预览、规则面板与界面同一个解析入口。
 *
 * 顺序：项目（F012，即使任务上留有 `scratch_path` 也项目优先，F043-DOC-011）→ 已记录的草稿目录 → 旧工作（全局目录，
 * 不建、不写）→ 草稿根可用即待创建（`<根>/<作用域键>`）→ 否则不可用。只读、不查文件系统；落盘经 {@link ScratchPort}。
 */
import { join } from 'node:path'

import { scopeFactsOf, scratchKeyOf, scratchScopeKeyOf, scratchScopeOf } from '@qiaozhi/orkest-core-domain'
import type { Dispatch, ScratchScope, ScratchScopeFacts, WorkspaceView } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import { projectWorkspaceOf, scopeProjectIdOf } from './delivery-workspace.ts'
import type { ScratchPort } from './scratch-port.ts'
import { serializeRoomWrite, serializeTaskWrite } from './task-writes.ts'

type Reader = Pick<CoreStore, 'get' | 'list'>

export interface ScopeWorkspaceDeps {
  readonly store: Reader
  readonly scratch: Pick<ScratchPort, 'root'>
  readonly fallbackWorkspace: string
}

export type ScopeWorkspace =
  | { readonly kind: 'project'; readonly path: string; readonly referenceRepoIds: readonly string[] }
  | { readonly kind: 'scratch'; readonly path: string; readonly scope: ScratchScope }
  | { readonly kind: 'scratch_pending'; readonly path: string; readonly scope: ScratchScope }
  | { readonly kind: 'legacy'; readonly path: string }
  | { readonly kind: 'unavailable'; readonly code: 'workspace_unavailable' | 'scratch_unavailable'; readonly detail: string; readonly path?: string }

/** 作用域记录上的草稿目录（任务取任务记录，独立会话取会话记录）。 */
export function scratchPathOfScope(store: Pick<Reader, 'get'>, scope: ScratchScope): string | undefined {
  return scope.kind === 'task' ? store.get('tasks', scope.id)?.scratch_path : store.get('rooms', scope.id)?.scratch_path
}

/**
 * 记录与旧工作这两步（不需要草稿根）：已记录 → 草稿；旧工作 → 全局；都不是 → undefined（待创建或不可用，由草稿根决定）。
 * 交付、预览、界面与规则面板（`workspaceOfTask`）都经这一步判定（#51，F043-CODE-006）。
 * @param facts - 批量读取时预先算好的作用域事实（{@link scopeFactsOf}，F043-CODE-007）；缺省现算。
 */
export function recordedOrLegacyOf(deps: Pick<ScopeWorkspaceDeps, 'store' | 'fallbackWorkspace'>, scope: ScratchScope, facts?: ScratchScopeFacts): Extract<ScopeWorkspace, { readonly kind: 'scratch' | 'legacy' }> | undefined {
  const recorded = scratchPathOfScope(deps.store, scope)
  if (recorded !== undefined) return { kind: 'scratch', path: recorded, scope }
  const known = facts ?? scopeFactsOf(deps.store.list('dispatches'), deps.store.list('rooms'))
  return known.delivered.has(scratchScopeKeyOf(scope)) ? { kind: 'legacy', path: deps.fallbackWorkspace } : undefined
}

/** 无项目作用域的状态（不含项目判定）：已记录 → 草稿；旧工作 → 全局；草稿根可用 → 待创建；否则不可用。 */
export function scratchStateOf(deps: ScopeWorkspaceDeps, scope: ScratchScope, facts?: ScratchScopeFacts): Exclude<ScopeWorkspace, { readonly kind: 'project' }> {
  const known = recordedOrLegacyOf(deps, scope, facts)
  if (known !== undefined) return known
  const root = deps.scratch.root()
  if (!root.ok) return { kind: 'unavailable', code: 'scratch_unavailable', detail: root.detail }
  return { kind: 'scratch_pending', path: join(root.path, scratchKeyOf(scope)), scope }
}

/** 只读解析：记录所在作用域当前应得的工作目录。 */
export function resolveScopeWorkspace(deps: ScopeWorkspaceDeps, x: Pick<Dispatch, 'room_id'>): ScopeWorkspace {
  const project = projectWorkspaceOf(deps.store, x)
  if (project.kind === 'project') return project
  if (project.kind === 'unavailable') return { kind: 'unavailable', code: 'workspace_unavailable', detail: project.detail }
  return scratchStateOf(deps, scratchScopeOf(x, deps.store.list('rooms')))
}

/** 视图里「最近一次派工没能建出草稿目录」的原因前缀（F043-CODE-008）。 */
export const LAST_SCRATCH_FAILURE_PREFIX = '最近一次派工：'

/**
 * F043 IR-001：任务头 / 独立会话头的工作目录视图；项目任务与项目会话（F053 IR-003，或项目记录读不到）不给。
 * 草稿根在别的 git 仓库内、建不出目录只有派工时才知道：待创建的作用域若最近一次派工以 `scratch_unavailable` 结算，按不可用显示其原因（F043-CODE-008）。
 * @param facts - 批量读取时预先算好的作用域事实（F043-CODE-007）；缺省现算。
 */
export function workspaceViewOf(deps: ScopeWorkspaceDeps, scope: ScratchScope, facts?: ScratchScopeFacts): WorkspaceView | undefined {
  const inProject = scope.kind === 'task' ? deps.store.get('tasks', scope.id)?.project_id !== undefined : scopeProjectIdOf(deps.store, { room_id: scope.id }) !== undefined
  if (inProject) return undefined
  const known = facts ?? scopeFactsOf(deps.store.list('dispatches'), deps.store.list('rooms'))
  const w = scratchStateOf(deps, scope, known)
  switch (w.kind) {
    case 'scratch': return { kind: 'scratch', path: w.path }
    case 'scratch_pending': {
      const failed = known.lastScratchFailure.get(scratchScopeKeyOf(scope))
      return failed === undefined ? { kind: 'scratch_pending', path: w.path } : { kind: 'scratch_unavailable', reason: `${LAST_SCRATCH_FAILURE_PREFIX}${failed}` }
    }
    case 'legacy': return { kind: 'global', path: w.path }
    case 'unavailable': return { kind: 'scratch_unavailable', reason: w.detail }
  }
}

/**
 * 续派比较的对象（`delivery.ts` `chooseSession`、预览同口径）：项目取主目录、草稿取记录值；旧工作、待创建与不可用都是
 * undefined（旧工作的派工没有 `workspace_path`，不比较；待创建时不会有带路径的上一派工）。
 */
export function expectedPathOf(deps: ScopeWorkspaceDeps, x: Pick<Dispatch, 'room_id'>): string | undefined {
  const w = resolveScopeWorkspace(deps, x)
  return w.kind === 'project' || w.kind === 'scratch' ? w.path : undefined
}

/**
 * 写作用域的草稿目录记录（调用方在派工队列内；取锁顺序「派工队列 → 任务 / 会话链」与 `setProject` 一致）。
 * 在该记录的串行写链里重读：已有就沿用（写一次），否则写入（F043-DOC-002）。返回生效的路径；记录读不到返回 undefined。
 */
export async function recordScratchPath(store: CoreStore, scope: ScratchScope, path: string): Promise<string | undefined> {
  if (scope.kind === 'task') {
    return serializeTaskWrite(store, scope.id, async () => {
      const task = store.get('tasks', scope.id)
      if (task === undefined) return undefined
      if (task.scratch_path !== undefined) return task.scratch_path
      await store.put('tasks', { ...task, scratch_path: path })
      return path
    })
  }
  return serializeRoomWrite(store, scope.id, async () => {
    const room = store.get('rooms', scope.id)
    if (room === undefined) return undefined
    if (room.scratch_path !== undefined) return room.scratch_path
    await store.put('rooms', { ...room, scratch_path: path })
    return path
  })
}

