/**
 * 能力合并：声明值 × 探测值（spec FR-001 / AC-003 / AC-013）。
 *
 * 规则：
 * 1. 探测值存在即以探测为准（`source: 'probe'`）；不一致时**两个值都保留**并给可读原因。
 * 2. 探测值缺失时退回声明值（`source: 'declaration'`），原因写清「为什么只能退回」
 *    （离线 / 未报告 / 尚无探测）。
 * 3. `approvals_active` 是**探测专属位**：声明值不构成依据，未探测即 false，
 *    原因必须解释「协议支持不等于本机启用」。
 */

import { CAPABILITY_IDS, PROBE_ONLY_CAPABILITY_IDS } from './descriptor.ts'
import type { AdapterProbe, CapabilityBits, CapabilityId, ExecutorDescriptor } from './descriptor.ts'
import type { ExecutorId } from './executor-events.ts'

/** 单个能力位的合并结论。 */
export interface CapabilityResolution {
  readonly id: CapabilityId
  /** 声明值（描述符里的原值，原样保留）。 */
  readonly declared: boolean
  /** 探测值；`undefined` 表示本次探测没有报告该位。 */
  readonly probed?: boolean
  /** 生效值（消费方只看这个）。 */
  readonly effective: boolean
  /** 生效值来自哪里。 */
  readonly source: 'probe' | 'declaration'
  /** 可读原因（不一致时解释差在哪、哪条本机配置造成的）。 */
  readonly reason: string
  /** 声明与探测是否互相矛盾。 */
  readonly mismatch: boolean
}

/** 合并后的能力视图（可序列化，供服务与远程 runner 传递）。 */
export interface ResolvedCapabilities {
  readonly executorId: ExecutorId
  readonly state: 'online' | 'offline'
  readonly bits: CapabilityBits
  readonly details: readonly CapabilityResolution[]
  readonly mismatches: readonly CapabilityId[]
  readonly observedAt?: number
}

const PROBE_ONLY = new Set<string>(PROBE_ONLY_CAPABILITY_IDS)

/** 组装「探测缺失」时的可读原因。 */
function fallbackReason(id: CapabilityId, declared: boolean, probe: AdapterProbe | undefined): string {
  if (PROBE_ONLY.has(id)) {
    return `只能由运行时探测得出：本次探测未报告该位（协议支持 approvals=${String(declared)} 不构成依据）`
  }
  if (probe === undefined) return '尚未探测：保留声明值'
  if (probe.state === 'offline') return `适配器离线（${probe.offlineReason ?? '未给原因'}）：保留声明值`
  return '探测未报告该位：保留声明值'
}

/** 合并一个能力位。 */
function resolveOne(
  id: CapabilityId,
  declared: boolean,
  probe: AdapterProbe | undefined,
): CapabilityResolution {
  const probed = probe?.capabilities[id]
  const probeReason = probe?.reasons[id]
  const probeOnly = PROBE_ONLY.has(id)

  if (probed === undefined) {
    const effective = probeOnly ? false : declared
    return {
      id,
      declared,
      effective,
      source: probeOnly ? 'probe' : 'declaration',
      reason: fallbackReason(id, declared, probe),
      mismatch: false,
    }
  }

  // 探测专属位的声明值不构成依据（规则 3）：探测给出结论不是「不一致」——否则本机审批一启用就常驻一条假警告（F014 FR-005）。
  const mismatch = !probeOnly && declared !== probed
  const base = probeReason ?? (probed ? '探测成立' : '探测不成立')
  return {
    id,
    declared,
    probed,
    effective: probed,
    source: 'probe',
    reason: mismatch
      ? `声明 ${String(declared)}，探测 ${String(probed)}（以探测为准）：${base}`
      : base,
    mismatch,
  }
}

/**
 * 合并描述符与探测结果。
 * @param descriptor - 适配器注册的声明。
 * @param probe - 本次运行时探测；缺省表示尚未探测。
 */
export function resolveCapabilities(
  descriptor: ExecutorDescriptor,
  probe?: AdapterProbe,
): ResolvedCapabilities {
  const details = CAPABILITY_IDS.map(id => resolveOne(id, descriptor.capabilities[id], probe))
  const bits = Object.fromEntries(details.map(d => [d.id, d.effective])) as CapabilityBits
  return {
    executorId: descriptor.id,
    state: probe?.state ?? 'offline',
    bits,
    details,
    mismatches: details.filter(d => d.mismatch).map(d => d.id),
    ...(probe === undefined ? {} : { observedAt: probe.observedAt }),
  }
}
