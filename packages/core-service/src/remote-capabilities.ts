/**
 * F009：插件能力的 Remote 门面（从 `remote.ts` 拆出，守文件行数上限；语义不变）。
 */
import type { TaskActionView } from '@qiaozhi/orkest-contracts'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { PluginCapabilityAvailability } from './types.ts'

/**
 * F009 T011：插件能力 availability 的只读门面（IR-002）。Cordis 服务名与 `orkestCapabilities`（登记服务）错开，
 * 线上命名空间仍为 `orkestCapabilities`——浏览器侧挂载后是 `remote.orkestCapabilities`，只有 `list`；登记只在服务端。
 */
export class OrkestCapabilitiesRemote extends TypertRemoteService {
  private readonly caps: { list(): readonly PluginCapabilityAvailability[] }
  private readonly listActions: () => readonly TaskActionView[]
  constructor(ctx: Context, config: { caps: { list(): readonly PluginCapabilityAvailability[] }; actions?: () => readonly TaskActionView[] }) {
    super(ctx, 'orkestCapabilitiesRemote', { namespace: 'orkestCapabilities' })
    this.caps = config.caps
    this.listActions = config.actions ?? (() => [])
  }

  @Remote('list')
  async list(_input: Record<string, never>): Promise<readonly PluginCapabilityAvailability[]> { return this.caps.list() }

  /** F016 T009：能力登记的任务头动作（只含当前可用能力的）。 */
  @Remote('actions')
  async actions(_input: Record<string, never>): Promise<readonly TaskActionView[]> { return this.listActions() }
}
