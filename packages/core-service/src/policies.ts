/**
 * F016 T008 — `dispatch.policy` 的登记表（spec `IR-001` / `FR-008`；design §4 `orkestPolicies`）。
 *
 * 能力登记同步判定函数；Core 在成员建议、send 与推荐确认、交付前段三处调用。多个 policy 依次判，任一拒绝即拒绝；抛错按拒绝
 * （fail closed，子码 policy_error）。policy 只能拒绝，Core 已拒绝的派工不会到这里。登记只在进程内：能力停用 / 卸载即撤销。
 * 行为可用性也在这里：「执行」需要 Evidence 可用（命令核对与结果上报都在 Evidence 里）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { parseComboRef } from '@qiaozhi/orkest-contracts'
import type { DispatchPolicyInput, DispatchPolicyResult, PluginCapabilityState, WorkMode } from '@qiaozhi/orkest-contracts'
import { runPolicy } from '@qiaozhi/orkest-core-domain'
import type { DispatchPolicyCheck } from '@qiaozhi/orkest-core-domain'

import type { Rejection } from './dispatch-types.ts'
import { reject } from './rejection.ts'

/** 依赖某能力才可用的行为（v0.1 只有「执行」→ Evidence）。 */
const BEHAVIOR_NEEDS: Readonly<Partial<Record<WorkMode, string>>> = { execute: 'evidence' }
const USABLE: ReadonlySet<PluginCapabilityState> = new Set(['available', 'degraded'])

export interface PolicyRegistryDeps {
  /** 能力当前的 availability 状态（orkestCapabilities）。 */
  readonly capabilityState: (capabilityId: string) => PluginCapabilityState
  /**
   * F016-CODE-041：登记方 fiber 现在是哪个已登记且可用能力的 owner（`orkestCapabilities.ownerCapabilityOf`）；undefined = 不是。
   * 缺省 = 不按身份过滤（单测直接登记）。
   */
  readonly ownerCapabilityOf?: (fiber: unknown) => string | undefined
  /** policy 抛错时记 warn（design §4：记 warn 并按拒绝处理，F016-CODE-040）；缺省 console.warn。 */
  readonly warn?: (message: string) => void
}

/** 一条登记：判定与（经 Cordis 服务登记时）登记方 fiber。 */
interface PolicyEntry {
  readonly check: DispatchPolicyCheck
  readonly fiber?: unknown
}

export class PolicyRegistry {
  readonly #deps: PolicyRegistryDeps
  readonly #entries = new Set<PolicyEntry>()

  constructor(deps: PolicyRegistryDeps) {
    this.#deps = deps
  }

  /**
   * 登记一个判定；返回撤销函数。`fiber` = 登记方（经 `orkestPolicies` 登记时由服务填）：判定时只施加登记方此刻是已登记且可用能力
   * owner 的 policy——非能力插件登记的、或能力被 blocked / 不可用时，它的 policy 不生效（F016-CODE-041）。
   */
  register(check: DispatchPolicyCheck, fiber?: unknown): () => void {
    const entry: PolicyEntry = fiber === undefined ? { check } : { check, fiber }
    this.#entries.add(entry)
    return () => { this.#entries.delete(entry) }
  }

  /** 合成的判定；没有任何生效的登记时为 undefined（不施加 policy）。 */
  get check(): DispatchPolicyCheck | undefined {
    const ownerOf = this.#deps.ownerCapabilityOf
    const checks = [...this.#entries].filter(e => e.fiber === undefined || ownerOf === undefined || ownerOf(e.fiber) !== undefined).map(e => e.check)
    if (checks.length === 0) return undefined
    const warn = this.#deps.warn ?? (message => { console.warn(message) })
    return (input: DispatchPolicyInput): DispatchPolicyResult => {
      for (const c of checks) {
        const verdict = runPolicy(c, input)
        if (verdict.ok) continue
        if (verdict.code === 'policy_error') warn(`[orkest] dispatch.policy 出错，按拒绝处理（${input.point} · ${input.behavior} · ${input.comboRef}）：${verdict.text}`)
        return verdict
      }
      return { ok: true }
    }
  }

  behaviorAvailable(mode: WorkMode): boolean {
    const needs = BEHAVIOR_NEEDS[mode]
    return needs === undefined || USABLE.has(this.#deps.capabilityState(needs))
  }
}

/**
 * Cordis 服务 `orkestPolicies`：能力经 `ctx.orkestPolicies.register(check)` 登记 `dispatch.policy`。登记写在**调用方**的
 * `ctx.effect` 里（同 `orkestCapabilities`）：调用方 fiber dispose（插件停用 / 卸载）时自动撤销，Core 不再施加它。
 */
export class OrkestPolicies extends Service {
  // TS private 而不是 #：Cordis 把服务以代理交给调用方，代理上访问 # 私有成员会抛 TypeError。
  private readonly registry: PolicyRegistry

  constructor(ctx: Context, config: { readonly registry: PolicyRegistry }) {
    super(ctx, 'orkestPolicies')
    this.registry = config.registry
  }

  register(check: DispatchPolicyCheck): () => void {
    let off: (() => void) | undefined
    this.ctx.effect(() => {
      off = this.registry.register(check, this.ctx.fiber) // 记登记方 fiber：判定时按身份过滤（F016-CODE-041）
      return () => { off?.(); off = undefined }
    }, 'orkestPolicies.register')
    return () => { off?.(); off = undefined }
  }
}

/** 执行组合 ref 的执行器 id（policy 输入的 `executorId`）。 */
export function executorOfCombo(comboRef: string): string {
  return parseComboRef(comboRef)?.executorId ?? comboRef.split('/')[0] ?? ''
}

/** send / 推荐确认点：行为可用性与 policy（逐个目标按其执行组合判；没有组合的目标不判）。 */
export function confirmPolicyRejectionOf(reg: PolicyRegistry | undefined, taskId: string | undefined, mode: WorkMode, comboRefs: readonly (string | undefined)[]): Rejection | undefined {
  if (reg === undefined) return undefined
  if (!reg.behaviorAvailable(mode)) return reject('behavior_unavailable', '该行为当前不可用（「执行」需要 Evidence 插件）')
  const check = reg.check
  if (check === undefined) return undefined
  for (const comboRef of comboRefs) {
    if (comboRef === undefined) continue
    const verdict = check({ point: 'confirm', behavior: mode, comboRef, executorId: executorOfCombo(comboRef), ...(taskId === undefined ? {} : { taskId }) })
    if (!verdict.ok) return reject('policy_denied', verdict.text)
  }
  return undefined
}
