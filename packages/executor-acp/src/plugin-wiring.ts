/**
 * ACP 族执行器插件的共用装配（F047-QA-004：原 OpenCode / dsh 原生 / agy 三个插件各有一份逐字拷贝）——
 * spawn 记账（拉起即记、退出即销）、卸载时限时回收、读 profile 数据根。纯装配逻辑，不碰 `child_process`（进程一律经调用方给的 runner，#1）。
 * @module @qiaozhi/orkest-executor-acp/plugin-wiring
 */
import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import type { AcpProcessLike, AcpSpawn } from './types.ts'

/** F033 FR-012：卸载回收的等待上限（Orkest 各插件关闭不超过 3 秒；超限只放弃等待，seam 照样升级 SIGKILL）。 */
export const DISPOSE_BUDGET_MS = 2000

/** 拉起进程的最小结构面（runner-local 的 `LocalRunner.spawn` 满足它）。 */
export type AcpSpawnProcess = (spec: { readonly argv: readonly string[]; readonly cwd: string; readonly env?: Readonly<Record<string, string>> }) => AcpProcessLike

/**
 * 记账的 spawn：经它拉起的进程在退出前都记着，`disposeProcesses` 回收其中尚未退出的全部。
 * F050（design §2「账号句柄与删除」）：带关闭闸——`close()` 之后的 `spawn` 一律同步抛 `not_ready`，不调用底层拉起；
 * 在途的 `prepareLaunch` / 只读探测在 `await` 之后才到这里，同样被拒，删除之后不会再起新进程。`disposeProcesses` 开始即关闸。
 * @param spawnProcess - 底层拉起（runner.spawn）。
 * @param options.removedMessage - 关闸后拒绝的说明（缺省「执行器已卸载」）。
 */
export function trackedSpawn(spawnProcess: AcpSpawnProcess, options: { readonly removedMessage?: string } = {}): { readonly spawn: AcpSpawn; close(): void; disposeProcesses(): Promise<void> } {
  const live = new Set<AcpProcessLike>()
  let closed = false
  const spawn: AcpSpawn = spec => {
    if (closed) throw new ExecutorServiceError({ code: 'not_ready', message: options.removedMessage ?? '执行器已卸载，不再拉起进程' })
    const proc = spawnProcess({ argv: spec.argv, cwd: spec.cwd, ...(spec.env === undefined ? {} : { env: spec.env }) })
    live.add(proc)
    void proc.exit.then(() => { live.delete(proc) }, () => { live.delete(proc) })
    return proc
  }
  const close = (): void => { closed = true }
  return { spawn, close, disposeProcesses: async () => { close(); await Promise.all([...live].map(p => p.terminate().catch(() => undefined))) } }
}

/** 卸载时回收：等 `dispose` 结束，至多 `budgetMs`（超时只放弃等待）。 */
export async function disposeWithinBudget(dispose: () => Promise<void>, budgetMs: number = DISPOSE_BUDGET_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([dispose(), new Promise<void>(resolve => { timer = setTimeout(resolve, budgetMs) })])
  clearTimeout(timer)
}

/** profile 数据根（宿主 `profileContext.dir`）；拿不到或为空返回 undefined——调用方据此判不可用，不退回任何别的目录。 */
export function profileDataDirOf(ctx: { get(name: never): unknown }): string | undefined {
  const profile = ctx.get('profileContext' as never) as { dir?: unknown } | undefined
  return typeof profile?.dir === 'string' && profile.dir.length > 0 ? profile.dir : undefined
}
