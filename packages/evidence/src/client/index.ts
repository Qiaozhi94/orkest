/**
 * `@qiaozhi/orkest-evidence` 的浏览器半边（F016 T029，`FR-012` / `UX-001`）。两件事：
 *
 * 1. 挂载本包生成的 Typert Remote（`./remote`）——命名空间 `remote.orkestEvidence` 异步就绪；
 * 2. 向 Core 声明的 keyed 子座位 `task.view` 注册 key `acceptance` 的验收视图（owner props `{ taskId, focus? }`）。
 *    缺失态（未安装 / 停用 / 未注册）由 Core 渲染，本插件不声明任何新座位（静默失效 #3）。
 * 只做类型导入，不 value-import Core（静默失效 #5）。卸载时注册与挂载随本插件上下文一起撤销。
 * @module @qiaozhi/orkest-evidence/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@qiaozhi/orkest-contracts/client'
import evidenceRemote from '@qiaozhi/orkest-evidence/remote'

import { AcceptanceView } from './acceptance-view.tsx'
import { AcceptanceSummaryView } from './acceptance-summary.tsx'
import { evidenceApiOf } from './api.ts'
import type { Namespace } from './api.ts'
import { createConnectionStore } from './connection.ts'

export const name = '@qiaozhi/orkest-evidence'
export const inject = ['slots', 'remote'] as const

/** 验收视图在 `task.view` 的 key（= 已知能力目录的 viewKey）。 */
export const ACCEPTANCE_VIEW_KEY = 'acceptance'
/** F056 T028：概览内未关闭发现与独立验证摘要（不参与任务页签）。 */
export const ACCEPTANCE_SUMMARY_KEY = 'acceptance-summary'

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
  void host.remote.$mount(evidenceRemote).catch((error: unknown) => { console.error('[orkest-evidence] remote mount failed', error) })
  const connection = createConnectionStore()
  host.inject(['remote', 'remote.orkestEvidence'], scope => {
    connection.set(evidenceApiOf(scope.remote.orkestEvidence ?? {}))
    return () => { connection.set(undefined) }
  })
  // `task.view` 由 Core 的 `main` 条目声明；声明出现才注册、收回即撤销（「声明即占有」）。
  host.effect(() => host.slots.inject('task.view', () => host.slots.register(
    { name: 'task.view', key: ACCEPTANCE_VIEW_KEY, inject: () => ({ connection }) }, AcceptanceView,
  )), 'orkest-evidence: task.view acceptance')
  host.effect(() => host.slots.inject('task.view', () => host.slots.register(
    { name: 'task.view', key: ACCEPTANCE_SUMMARY_KEY, inject: () => ({ connection }) }, AcceptanceSummaryView,
  )), 'orkest-evidence: task.view acceptance-summary')
}
