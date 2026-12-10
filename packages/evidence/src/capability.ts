/**
 * F016 T018 — Evidence 能力的登记描述符（F009 `orkestCapabilities`；架构 §6.1：`task.view` / `task.facet` / `task.action` /
 * `dispatch.policy` 的使用方）。`task.view` 的 name = 目录项的 viewKey（`acceptance`，`KNOWN_PLUGIN_CAPABILITIES` 已登记）。
 */
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { PluginCapabilityDescriptor } from '@qiaozhi/orkest-contracts'

export const EVIDENCE_PACKAGE = '@qiaozhi/orkest-evidence'
export const EVIDENCE_CAPABILITY_ID = 'evidence'
/** 验收视图的 viewKey。 */
export const ACCEPTANCE_VIEW = 'acceptance'
/** 任务概览「验收 N/M 已独立验证」的 facet_kind。 */
export const ACCEPTANCE_FACET = 'evidence.progress'
/** 任务头「验收」动作。 */
export const ACCEPTANCE_ACTION = 'evidence.open'
/** 「执行只派给能取证的执行器」。 */
export const EXECUTE_POLICY = 'evidence.execute'

export const EVIDENCE_CAPABILITY: PluginCapabilityDescriptor = {
  id: EVIDENCE_CAPABILITY_ID,
  version: '0.1.0',
  owner_package: EVIDENCE_PACKAGE,
  contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
  contributions: [
    { name: ACCEPTANCE_VIEW, kind: 'task.view', required: true },
    { name: ACCEPTANCE_FACET, kind: 'task.facet', required: false },
    { name: ACCEPTANCE_ACTION, kind: 'task.action', required: false },
    { name: EXECUTE_POLICY, kind: 'dispatch.policy', required: false },
  ],
}
