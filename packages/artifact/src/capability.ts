/**
 * F015 T020 —— Artifact 能力的登记描述符（F009 `orkestCapabilities`；design §4「orkestOutputs」的写入者判定依据）。
 *
 * 贡献名必须与 Core 的核对口径一致：`output.kind` 的 name = OutputRef 的 kind（`artifact`），`task.facet` 的 name =
 * facet_kind（`artifact.count`）；`task.view` 的 name = 目录项的 viewKey（`resources`）。
 */
import { PLUGIN_CAPABILITY_CONTRACT_VERSION } from '@qiaozhi/orkest-contracts'
import type { PluginCapabilityDescriptor } from '@qiaozhi/orkest-contracts'

export const ARTIFACT_PACKAGE = '@qiaozhi/orkest-artifact'
export const ARTIFACT_CAPABILITY_ID = 'artifact'
/** OutputRef 的 kind。 */
export const ARTIFACT_OUTPUT_KIND = 'artifact'
/** 任务概览「产出 N」的 facet_kind。 */
export const ARTIFACT_COUNT_FACET = 'artifact.count'
/** 资源视图的 viewKey（KNOWN_PLUGIN_CAPABILITIES 的目录项）。 */
export const RESOURCES_VIEW = 'resources'

export const ARTIFACT_CAPABILITY: PluginCapabilityDescriptor = {
  id: ARTIFACT_CAPABILITY_ID,
  version: '0.1.0',
  owner_package: ARTIFACT_PACKAGE,
  contract_version: PLUGIN_CAPABILITY_CONTRACT_VERSION,
  contributions: [
    { name: RESOURCES_VIEW, kind: 'task.view', required: true },
    { name: ARTIFACT_OUTPUT_KIND, kind: 'output.kind', required: true },
    { name: ARTIFACT_COUNT_FACET, kind: 'task.facet', required: false },
  ],
}
