/**
 * F016 T009 — `orkestActions`：能力登记任务头动作（`task.action`；spec `IR-002` / `FR-012`；design §4 `orkestActions`）。
 *
 * 登记写在**调用方**的 `ctx.effect` 里（同 `orkestPolicies`）：插件停用 / 卸载即撤销。归属不在登记时判（插件 `apply` 里能力
 * 还不是 available），而在列出时按登记者 fiber 现算——是某个已登记且可用能力的 owner 才列出（带该能力 id），否则不列；能力停用后
 * 动作随之消失（DOC-009）。动作只做导航（Core 任务头渲染、点击切到 viewKey 并带 focus）。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { TaskActionDescriptor, TaskActionView } from '@qiaozhi/orkest-contracts'

interface Entry { readonly fiber: unknown; readonly actions: readonly TaskActionDescriptor[] }

export class ActionRegistry {
  readonly #entries = new Set<Entry>()

  add(fiber: unknown, actions: readonly TaskActionDescriptor[]): () => void {
    const entry: Entry = { fiber, actions: [...actions] }
    this.#entries.add(entry)
    return () => { this.#entries.delete(entry) }
  }

  /** 当前可显示的动作：登记者是可用能力的 owner（`ownerOf` 现算）。 */
  list(ownerOf: (fiber: unknown) => string | undefined): TaskActionView[] {
    const out: TaskActionView[] = []
    for (const e of this.#entries) {
      const capabilityId = ownerOf(e.fiber)
      if (capabilityId !== undefined) for (const a of e.actions) out.push({ ...a, capabilityId })
    }
    return out
  }
}

/** Cordis 服务：插件经 `ctx.orkestActions.register(descriptors)` 登记。 */
export class OrkestActions extends Service {
  // TS private 而不是 #：Cordis 把服务以代理交给调用方，代理上访问 # 私有成员会抛 TypeError。
  private readonly registry: ActionRegistry

  constructor(ctx: Context, config: { readonly registry: ActionRegistry }) {
    super(ctx, 'orkestActions')
    this.registry = config.registry
  }

  register(actions: readonly TaskActionDescriptor[]): () => void {
    let off: (() => void) | undefined
    const caller = this.ctx
    caller.effect(() => {
      off = this.registry.add(caller.fiber, actions)
      return () => { off?.(); off = undefined }
    }, 'orkestActions.register')
    return () => { off?.(); off = undefined }
  }
}
