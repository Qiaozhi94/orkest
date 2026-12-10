/**
 * F016 — 插件的事件接线与启动对账（design §4「Event / Trace Contract」、§5；NFR-002）。
 *
 * - `orkest/evidence-declared` → 处理该执行的 evidence（intake.ts）；
 * - `orkest/dispatch-transition` 到 submitted → 为它带着的 Finding 写 sent（findings-send.ts）；
 * - 启动对账：先前推主张指针（`forwardClaimPointers`），再在 Core 未就绪 / 能力还没可用时稍后重试，成功一次为止——evidence 全量重放、派工侧补写 sent 与补核对（reconcile.ts）、
 *   验收结论重报（都幂等）。
 * 事件只作通知（进程内），丢了由下次启动对账补。插件写入一律经串行队列（各模块内部）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { EVIDENCE_DECLARED_EVENT } from '@qiaozhi/orkest-contracts'
import type { EvidenceDeclaredEvent, PluginCapabilityAvailability } from '@qiaozhi/orkest-contracts'

import { reconcileAcceptanceReports } from './acceptance.ts'
import type { AcceptanceCore } from './acceptance.ts'
import { createAnchorResolver } from './anchor.ts'
import { checkSettledExecute } from './command-check.ts'
import type { SettledExecuteCore } from './command-check.ts'
import type { ArtifactsLike } from './anchor.ts'
import { forwardClaimPointers } from './claims.ts'
import { markSent } from './findings-send.ts'
import type { FindingsSendCore } from './findings-send.ts'
import { processEvidenceDeclared, reconcileEvidence } from './intake.ts'
import type { IntakeCore } from './intake.ts'
import { reconcileDispatches } from './reconcile.ts'
import type { EvidenceRejection, EvidenceRuntime } from './runtime.ts'
import { isRejection, rejectWith } from './runtime.ts'

/** `orkestCapabilityApi` 的最小面（Core 的插件专用入口；结构类型，不 value-import Core）。 */
export type CapabilityApiLike = IntakeCore & FindingsSendCore & AcceptanceCore & SettledExecuteCore

export const DISPATCH_TRANSITION_EVENT = 'orkest/dispatch-transition'
const RETRY_MS = 2000
const MAX_TRIES = 90

export interface WiringHost {
  readonly api: CapabilityApiLike
  readonly availability: (capabilityId: string) => PluginCapabilityAvailability
  /** 该任务的验收数据有变化（验收进度 facet 重算，T030）。 */
  readonly onTaskChanged?: (taskId: string) => void
}

/** 接线的句柄：首次启动对账的结果与在途事件处理（卸载收尾、测试支架等它落完）。 */
export interface EvidenceWiring {
  /** 首次启动对账完成 → true；放弃或已卸载 → false。 */
  readonly reconciled: Promise<boolean>
  /** 等此刻在途的事件处理（evidence 受理、写 sent、命令核对）结束。 */
  idle(): Promise<void>
}

export function wireEvidence(ctx: Context, rt: EvidenceRuntime, host: WiringHost): EvidenceWiring {
  // 主张指针前推（崩在「写 revision → 推指针」之间、或新建崩在补建主张之前，F016-CODE-004）：在接事件之前入串行队列，
  // 事件触发的证据写入与首次对账都排在它之后；失败不抛（重试时再推，幂等）。
  const forward = (): Promise<EvidenceRejection | undefined> => forwardClaimPointers(rt).then(
    () => undefined, (error: unknown) => rejectWith('forward_failed', `主张指针前推失败：${String(error)}`))
  let forwarded = forward()
  const anchor = createAnchorResolver({
    artifactState: () => host.availability('artifact').state,
    artifacts: () => ctx.get('orkestArtifacts' as never) as ArtifactsLike | undefined,
    dispatchView: async id => { const v = await host.api.dispatchView(id); return isRejection(v) ? undefined : v },
  })
  const inflight = new Set<Promise<unknown>>()
  const track = (work: Promise<unknown>): void => {
    const settled = work.then(() => undefined, () => undefined)
    inflight.add(settled)
    void settled.then(() => { inflight.delete(settled) })
  }
  const on = (ctx as unknown as { on(name: string, listener: (event: never) => void): () => void }).on.bind(ctx)
  on(EVIDENCE_DECLARED_EVENT, (event: EvidenceDeclaredEvent) => {
    track(processEvidenceDeclared(rt, host.api, anchor, event).then(
      r => { host.onTaskChanged?.(event.task_id); if (r !== undefined) rt.log.warn(`处理 evidence（${event.execution_id}）未完成（${r.code}）：下次启动对账补`) },
      (error: unknown) => { rt.log.warn(`处理 evidence（${event.execution_id}）失败：${String(error)}`) }))
  })
  on(DISPATCH_TRANSITION_EVENT, (event: { dispatch_id: string; task_id?: string; to: string; at: string }) => {
    const changed = () => { if (event.task_id !== undefined) host.onTaskChanged?.(event.task_id) }
    track(markSent(rt, host.api, event).then(changed, (error: unknown) => { rt.log.warn(`写 sent（${event.dispatch_id}）失败：${String(error)}`) }))
    // 执行派工结算 → 命令核对（结果经 Core recordOutcome 推进「验证」实例）。
    track(checkSettledExecute(rt, host.api, event).catch((error: unknown) => { rt.log.warn(`命令核对（${event.dispatch_id}）失败：${String(error)}`) }))
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let finish: (done: boolean) => void = () => {}
  const reconciled = new Promise<boolean>(resolve => { finish = resolve })
  ctx.effect(() => () => { disposed = true; clearTimeout(timer); finish(false) }, 'orkest-evidence.reconcile')
  let acceptanceReported = false
  const attempt = async (tries: number): Promise<void> => {
    if (disposed) return
    // evidence 侧有执行被拒（Core 暂时读不到）不挡派工侧补处理与验收重报：都跑一遍，返回先出现的拒绝让整轮重试（都幂等，F016-CODE-063 / 082）。
    // 验收重报全部成功后后续轮次不再重报（Core 按 sourceAcceptanceId 幂等，只是省掉重复调用）。
    const failed = await forwarded.then(async f => f ?? (async () => {
      const evidence = await reconcileEvidence(rt, host.api, anchor)
      const dispatches = await reconcileDispatches(rt, host.api)
      if (!acceptanceReported) acceptanceReported = await reconcileAcceptanceReports(rt, host.api)
      return evidence ?? dispatches
    })()).catch((error: unknown) => ({ ok: false as const, code: 'error', message: String(error) }))
    if (failed === undefined) { rt.log.info('启动对账完成'); finish(true); return }
    if (tries >= MAX_TRIES) { rt.log.warn(`启动对账放弃（${failed.code}）：${failed.message}`); finish(false); return }
    forwarded = forward()
    timer = setTimeout(() => { void attempt(tries + 1) }, RETRY_MS)
  }
  // 激活完成后再调能力入口（激活过程中能力还不是 available，身份判定不通过）。
  timer = setTimeout(() => { void attempt(1) }, 0)
  return {
    reconciled,
    idle: async () => { while (inflight.size > 0) await Promise.all(inflight) },
  }
}
