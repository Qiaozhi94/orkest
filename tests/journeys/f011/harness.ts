/**
 * F011 层 2 旅程台（tasks.md T101–T103）：F003 旅程台（Core 公开服务 + 可控假执行器 + 临时目录里的真实 storage-domain）+ 生命周期服务
 * （与 wiring.ts 同一组装：同一个派工服务、协调服务、执行器替身）。经服务入口驱动，Core 下发了什么以假执行器收到的输入为准。
 */
import { createOperationLog } from '@qiaozhi/orkest-core-storage'
import { LifecycleService, ProjectionService, TaskService } from '@qiaozhi/orkest-core-service/logic'

import { createJourneyHarness } from '../f003/harness.ts'
import type { JourneyHarness } from '../f003/harness.ts'

export interface F011Journey {
  readonly h: JourneyHarness
  readonly lifecycle: LifecycleService
  /** orkestTasks（改目标）与只读投影（按版本取目标正文）。 */
  readonly tasks: TaskService
  readonly projection: ProjectionService
  close(): Promise<void>
}

export async function createF011Journey(): Promise<F011Journey> {
  const h = await createJourneyHarness()
  const { store, dispatch, coordinator, executors } = h.raw
  executors.setCapabilities('codex', { stop: true })
  executors.setCapabilities('claude-code', { stop: true })
  const operations = createOperationLog(store)
  const now = () => new Date().toISOString()
  const lifecycle = new LifecycleService({ store, operations, now, dispatch, coordinator, executors, timeoutMs: 2_000, pollMs: 5, log: () => undefined })
  const tasks = new TaskService({ store, operations, now })
  const projection = new ProjectionService({ store, readSessionEvents: executors.readSessionEvents })
  return { h, lifecycle, tasks, projection, close: () => h.close() }
}

export const ok = <T>(r: T): Exclude<T, { readonly ok: false }> => {
  if (typeof r === 'object' && r !== null && 'ok' in r && (r as { ok: unknown }).ok === false) throw new Error(`被拒：${JSON.stringify(r)}`)
  return r as Exclude<T, { readonly ok: false }>
}
