/**
 * CODE-005 — 执行器可用性判定（spec NFR-003，用户裁决 2026-09-24「离线读缓存」）。
 *
 * 真实探测一次数秒（codex 要拉起 app-server，claude 要跑 --version / auth status），发送路径上实时探测会让首响违反
 * NFR-001、且占住串行队列堵住全部 Core 写入。所以：
 * - 「插件未加载」实时判定：读注册表的能力位缓存（廉价、不触发探测；未注册的执行器读不到任何能力位）；
 * - 「离线 / 降级」读最近一次探测结论：首次使用时预热一次，之后超过 TTL 在后台刷新（不阻塞本次判定），
 *   界面刷新执行器状态时也顺带更新（`update`）。滞后期内派出的工在交付时由执行器拒绝并落 failed（带失败码），
 *   不会产生无归属执行。
 */
import { agyAccountOfExecutor, codexAccountOfExecutor, codexAccountReason, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, OrkestAdmissionService, RuntimeService } from '@qiaozhi/orkest-contracts'

type Listings = Awaited<ReturnType<ExecutorService['list']>>
type Runtime = Awaited<ReturnType<RuntimeService['local']>>

export interface AvailabilityDeps {
  readonly executors: Pick<ExecutorService, 'list' | 'capability'>
  readonly runtimes?: Pick<RuntimeService, 'local' | 'live'>
  /** F055：统一准入服务（新派工优先读账号与家族生命周期门控）。 */
  readonly admission?: OrkestAdmissionService
  /** 探测结论的有效期（毫秒，缺省 30 秒）；过期后下一次判定触发后台刷新。 */
  readonly ttlMs?: number
}

export class AvailabilityCache {
  private readonly deps: AvailabilityDeps
  private snapshot: { readonly at: number; readonly listings: Listings; readonly runtime?: Runtime } | undefined
  private refreshing: Promise<void> | undefined

  constructor(deps: AvailabilityDeps) {
    this.deps = deps
  }

  /** 重新探测并替换结论（并发调用合并成一次）。 */
  refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      const [listings, runtime] = await Promise.all([this.deps.executors.list(), this.deps.runtimes?.local()])
      this.update(listings, runtime)
    })().finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  /** 别处刚做过的探测结论（界面刷新执行器状态时）直接收下，省一次探测。 */
  update(listings: Listings, runtime?: Runtime): void {
    this.snapshot = { at: Date.now(), listings, ...(runtime === undefined ? {} : { runtime }) }
  }

  /** F052 FR-011：最近一次探测结论里的执行器描述（同步、不触发探测；从未预热 = undefined）。严格档入口闸在发送路径上读它。 */
  descriptors(): readonly Listings[number]['descriptor'][] | undefined {
    return this.snapshot?.listings.map(l => l.descriptor)
  }

  /** 不可用的可读原因（新派工 / 引导准入）；可用返回 undefined。 */
  async reasonFor(executorId: string): Promise<string | undefined> {
    const adm = this.deps.admission?.checkSync(executorId)
    if (adm !== undefined && !adm.allowed) return adm.reason ?? `${executorId} 当前受 CLI 生命周期限制，不可派工`
    if (await this.deps.executors.capability(executorId, 'resume') === undefined) {
      return notLoadedReason(executorId)
    }
    if (this.snapshot === undefined) await this.refresh()
    else if (Date.now() - this.snapshot.at > (this.deps.ttlMs ?? 30_000)) void this.refresh().catch(() => undefined)
    const listing = this.snapshot?.listings.find(l => l.descriptor.id === executorId)
    const info = this.snapshot?.runtime?.adapters.find(a => a.executorId === executorId)
    if (isPrivateCodexExecutor(executorId)) {
      const live = this.deps.runtimes?.live?.()
      const current = live?.get(executorId)
      const valid = live === undefined || (current?.registration !== undefined && info?.registration === current.registration && info.codexAuthRevision === current.codexAuthRevision)
      return codexAccountReason(executorId, valid && info?.state === 'online' && info.stateUnknown !== true ? info.codexAccount : undefined, Date.now())
    }
    if (listing === undefined || listing.capabilities.state === 'online') return undefined
    // F033 FR-016：没拿到探测结论（状态未知）不是离线——不挡发送，真派不出去由交付按既有失败路径结算。
    if (info?.stateUnknown === true) return undefined
    return `${executorId} 当前不可用（${info?.reason ?? '离线'}）：会话只读`
  }

  /**
   * F054-CODE-001：已受理轮次的控制可用性（停止 / 审批应答 / 提问作答），不依赖私有 Codex 账号的 30 秒新轮次认证缓存。
   */
  async controlReasonFor(executorId: string): Promise<string | undefined> {
    const adm = this.deps.admission?.checkControlSync?.({ executorId })
    if (adm !== undefined && !adm.allowed) return adm.reason ?? `${executorId} 当前不再受理执行控制`
    if (await this.deps.executors.capability(executorId, 'resume') === undefined) {
      return notLoadedReason(executorId)
    }
    if (this.snapshot === undefined) await this.refresh()
    else if (Date.now() - this.snapshot.at > (this.deps.ttlMs ?? 30_000)) void this.refresh().catch(() => undefined)
    const listing = this.snapshot?.listings.find(l => l.descriptor.id === executorId)
    if (listing === undefined || listing.capabilities.state === 'online') return undefined
    const info = this.snapshot?.runtime?.adapters.find(a => a.executorId === executorId)
    if (info?.stateUnknown === true) return undefined
    return `${executorId} 当前不可用（${info?.reason ?? '离线'}）：会话只读`
  }
}

/**
 * 执行器不在注册表时的不可用原因（NFR-003）。F050 T016：agy 的额外账号不在册 = 账号已从列表删除（插件还在），
 * 写「agy 账号 <id> 已移除」而不是「插件未加载」，免得误导。
 * @param executorId - 执行器 id。
 */
export function notLoadedReason(executorId: string): string {
  if (isPrivateCodexExecutor(executorId)) return `Codex 账号 ${codexAccountOfExecutor(executorId)} 已移除：原会话可查看，恢复同一账号后可续接`
  const account = agyAccountOfExecutor(executorId)
  if (account !== undefined && account !== '') return `agy 账号 ${account} 已移除：它的组合不可派工、会话只读（在运行时页 agy 里以同一 id 加回即可恢复）`
  return `${executorId} 当前不可用：执行器插件未加载，会话只读`
}
