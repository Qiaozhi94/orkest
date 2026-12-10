/**
 * F005 T032 — dsh 原生协调载体：把 `ctx.llm`（dsh 的 LlmRuntime）适配成 `NativeCarrier`（design §5「协调调用」、DOC-081）。
 *
 * - `ctx.llm` 是**可选**依赖：插件不在 inject 里声明它（声明即必需，未配模型时整个 core-service 不装载），每次用时经 `ctx.get('llm')`
 *   现取；取不到 → `available() = false`，解析到原生的协调调用落 `failed(llm_unavailable)`。
 * - 缺省路由不在 LlmRuntime 里：取 `agentDefaultModel.currentSelection()`（dsh 的「缺省模型」设置，含所选深度）。
 * - 路由带深度（组合引用的深度段，F041 T009b）→ `stream` 的 `reasoningEffort`；不带 = provider 缺省。
 * - 只有流式接口：带且只带 recommend 工具调一次，收 `block-end` 里的 `tool-call` 块，入参是模型产出的原始 JSON 串；
 *   `finish.reason.kind = 'error'` 视为载体失败（抛错，由协调调用记 failed）。
 *
 * 结构类型只描述用到的那几个成员，不 value-import dsh 的包（静默失效清单 #5）。
 */

import type { HostToolSpec } from '@qiaozhi/orkest-contracts'

import type { NativeCarrier, NativeRoute, NativeRouteListing } from './coordinator-call.ts'

type Chunk =
  | { readonly type: 'block-end'; readonly block: { readonly type: string; readonly name?: string; readonly arguments?: string } }
  | { readonly type: 'finish'; readonly reason: { readonly kind: string; readonly message?: string } }
  | { readonly type: string }

/**
 * 推荐请求的输入消息（F035 FR-006，与 dsh 0.2.1 `RequestUserInput` 一致：`llm/src/types.ts:487`）——只有 `role` 与 `content`；
 * 0.1.6 曾带的 `id` 与 `source: { kind: 'plugin' }` 在 0.2.1 的 `MessageSource` 里已不存在。
 */
export interface RecommendInputMessage {
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
}

/** `ctx.llm` 用到的成员。 */
export interface LlmLike {
  listProviders(): readonly { readonly id: string }[]
  listModels(provider: string): Promise<readonly { readonly id: string }[]>
  stream(options: {
    provider: string; model: string
    /** F041 T009b：dsh 0.2.1 `GenerateOptions.reasoningEffort`（`packages/llm/llm/src/types.ts`）；不带 = provider 缺省。 */
    reasoningEffort?: string
    system: string; messages: readonly RecommendInputMessage[]
    tools: { name: string; description: string; parameters: Record<string, unknown> }[]; signal: AbortSignal
  }): AsyncIterable<Chunk>
}

/** `ctx.agentDefaultModel` 用到的成员。 */
export interface DefaultModelLike {
  currentSelection(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
}

export function nativeCarrierOf(get: { llm: () => LlmLike | undefined; defaultModel: () => DefaultModelLike | undefined }): NativeCarrier {
  return {
    available: () => get.llm() !== undefined,
    async routes(): Promise<NativeRouteListing> {
      const llm = get.llm()
      if (llm === undefined) return { routes: [], unlisted: [] }
      const routes: NativeRoute[] = []
      const unlisted: string[] = []
      for (const p of llm.listProviders()) {
        // 列不出来的 provider 单独记下：吞成空列表会让它的合法路由被当成「清单里没有」（F005-CODE-025），
        // 整体抛错又会连带丢掉健康 provider 的路由（F005-CODE-029）。
        const models = await llm.listModels(p.id).catch(() => undefined)
        if (models === undefined) unlisted.push(p.id)
        else for (const m of models) routes.push({ provider: p.id, model: m.id })
      }
      return { routes, unlisted }
    },
    async defaultRoute(): Promise<NativeRoute | undefined> {
      if (get.llm() === undefined) return undefined
      const selection = get.defaultModel()?.currentSelection()
      if (selection === undefined || selection.provider === '' || selection.model === '') return undefined
      // F041 T009b：缺省模型设置里选了深度就带上（dsh `ModelSelection.reasoningEffort`）。
      const effort = typeof selection.reasoningEffort === 'string' && selection.reasoningEffort !== '' ? { effort: selection.reasoningEffort } : {}
      return { provider: selection.provider, model: selection.model, ...effort }
    },
    async recommend(input: { route: NativeRoute; system: string; prompt: string; tool: HostToolSpec; signal: AbortSignal }): Promise<{ toolArgs?: unknown }> {
      const llm = get.llm()
      if (llm === undefined) throw new Error('llm_unavailable')
      const message: RecommendInputMessage = { role: 'user', content: [{ type: 'text', text: input.prompt }] }
      let args: unknown
      let found = false
      for await (const chunk of llm.stream({
        provider: input.route.provider, model: input.route.model, ...(input.route.effort === undefined ? {} : { reasoningEffort: input.route.effort }),
        system: input.system, messages: [message],
        tools: [{ name: input.tool.name, description: input.tool.description, parameters: { ...input.tool.inputSchema } }], signal: input.signal,
      })) {
        if (chunk.type === 'block-end' && 'block' in chunk && chunk.block.type === 'tool-call' && chunk.block.name === input.tool.name && !found) {
          found = true
          args = parseArguments(chunk.block.arguments)
        }
        if (chunk.type === 'finish' && 'reason' in chunk && chunk.reason.kind === 'error') throw new Error(chunk.reason.message ?? 'llm error')
      }
      return found ? { toolArgs: args } : {}
    },
  }
}

/** 模型产出的原始 JSON 串；解析不了就原样交出去，由形状校验判不通过（不猜）。 */
function parseArguments(raw: string | undefined): unknown {
  if (raw === undefined) return undefined
  try { return JSON.parse(raw) as unknown } catch { return raw }
}
