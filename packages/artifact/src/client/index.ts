/**
 * `@qiaozhi/orkest-artifact` 的浏览器半边（F015 T024，`FR-010`）。两件事：
 *
 * 1. 挂载本包生成的 Typert Remote（`./remote`）——命名空间 `remote.orkestArtifacts` 异步就绪；
 * 2. 向 Core 声明的 keyed 子座位 `task.view` 注册 key `resources` 的资源视图（owner props `{ taskId, focus? }`，
 *    `@qiaozhi/orkest-contracts/client`）。缺失态（未安装 / 停用 / 未注册）由 Core 渲染，本插件不声明任何新座位（静默失效 #3）。
 *
 * 与 Core 的协作只经 Remote 命名空间（`remote.orkestWorkspace` / `remote.orkestProjection`），全部
 * 可选注入、只做类型导入，不 value-import Core（静默失效 #5）。卸载时注册与挂载随本插件上下文一起撤销。
 * @module @qiaozhi/orkest-artifact/client
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: ui-renderer 的 `ctx.slots` Context 合并；contracts/client 的 `task.view` SlotMap 条目。
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@qiaozhi/orkest-contracts/client'
import artifactRemote from '@qiaozhi/orkest-artifact/remote'

import { artifactsApiOf, labelsApiOf, workspaceApiOf } from './api.ts'
import type { Namespace } from './api.ts'
import { createConnectionStore } from './connection.ts'
import { ResourcesView } from './resources-view.tsx'

export const name = '@qiaozhi/orkest-artifact'
export const inject = ['slots', 'remote'] as const

/** 资源视图在 `task.view` 的 key（= 已知能力目录的 viewKey，capability 登记的 `task.view` 贡献名）。 */
export const RESOURCES_VIEW_KEY = 'resources'

interface SlotsLike {
  inject(key: string, fn: () => () => void): () => void
  register(options: { readonly name: string; readonly key?: string; readonly inject?: () => Record<string, unknown> }, component: unknown): () => void
}

interface Host {
  readonly slots: SlotsLike
  readonly remote: { $mount(contribution: unknown): Promise<unknown> }
  inject(deps: readonly string[], fn: (scope: { readonly remote: Readonly<Record<string, Namespace | undefined>> }) => () => void): void
  effect(fn: () => () => void, label?: string): void
}

export function apply(ctx: Context): void {
  const host = ctx as unknown as Host
  void host.remote.$mount(artifactRemote).catch((error: unknown) => { console.error('[orkest-artifact] remote mount failed', error) })
  const connection = createConnectionStore()
  // 各命名空间各自注入：缺一个只让对应分区停在读取中（或派工标签退回 id），不拖住别的。
  host.inject(['remote', 'remote.orkestArtifacts'], scope => {
    connection.patch({ artifacts: artifactsApiOf(scope.remote.orkestArtifacts ?? {}) })
    return () => { connection.patch({ artifacts: undefined }) }
  })
  host.inject(['remote', 'remote.orkestWorkspace'], scope => {
    connection.patch({ workspace: workspaceApiOf(scope.remote.orkestWorkspace ?? {}) })
    return () => { connection.patch({ workspace: undefined }) }
  })
  host.inject(['remote', 'remote.orkestProjection'], scope => {
    connection.patch({ labels: labelsApiOf(scope.remote.orkestProjection ?? {}) })
    return () => { connection.patch({ labels: undefined }) }
  })
  // `task.view` 由 Core 的 `main` 条目声明；声明出现才注册、收回即撤销（「声明即占有」，未声明就注册会抛错）。
  host.effect(() => host.slots.inject('task.view', () => host.slots.register(
    { name: 'task.view', key: RESOURCES_VIEW_KEY, inject: () => ({ connection }) }, ResourcesView,
  )), 'orkest-artifact: task.view resources')
}
