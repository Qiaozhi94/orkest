/**
 * F041：dsh 原生成员的脚本化 OpenAI 兼容 provider（`/v1/chat/completions`，SSE），e2e 与冒烟共用；**不调真实模型、不需要 key**。
 *
 * 协议沿用 F041 探针（`spikes/dsh-native-member-probe/fake-openai-r2.mjs`）：按最后一条用户消息里的指令决定回答，每个回答带 usage。
 * 为了让一次派工里的多步（工具调用 → 工具结果 → 下一步）可确定，这里把指令换成**场景标记** `[[llm:<名字>]]`：
 * - 取最后一条带场景标记的用户消息里的**最后一个**标记（装配的上下文在前、本次指令在后）；
 * - 步号 = 该消息之后已有的 `tool` 消息数（工具结果回来一次进一步）；步用完答 `DONE <名字>`；
 * - 没有标记的请求（协调调用、标题生成等）答 `PONG`。
 * 场景由测试在进程内登记（{@link FakeLlm.script}），请求逐条记下供断言（工具清单、标记、末条工具结果、正文全文）。
 *
 * 本文件是测试代码：起 HTTP 服务不受静默失效清单 #1 约束。
 */
import { createServer } from 'node:http'
import type { Server } from 'node:http'

/** 一步：流式文本 / 一次工具调用 / 按上文答「记得 / 不记得」/ 慢回答（停止用）。 */
export type LlmStep =
  | { readonly text: string; readonly chunks?: number; readonly delayMs?: number }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>> }
  | { readonly recall: string; readonly yes: string; readonly no: string }
  | { readonly sleepMs: number; readonly text: string }

export interface LlmRequest {
  readonly at: number
  readonly marker: string | undefined
  readonly step: number
  readonly tools: readonly string[]
  readonly model: string | undefined
  readonly reasoningEffort: string | undefined
  readonly lastToolResult: string | undefined
  /** 请求正文全文（JSON）。 */
  readonly body: string
}

export interface FakeLlm {
  /** OpenAI 兼容的 baseURL（`http://127.0.0.1:<port>/v1`）。 */
  readonly baseURL: string
  /** 登记（或替换）一个场景。 */
  script(name: string, steps: readonly LlmStep[]): void
  requests(): readonly LlmRequest[]
  close(): Promise<void>
}

/** 场景标记写法：`[[llm:<名字>]]`。 */
export const llmMarker = (name: string): string => `[[llm:${name}]]`

/** 脚本化 provider 的路由名与模型（e2e / 冒烟给所属 profile 写的 `llm-pi-ai` 路由同名）。 */
export const FAKE_PROVIDER = 'fake-e2e'
export const FAKE_MODEL = 'fake-model'
/** 路由的 `apiKeyEnv`：隔离 home 的 `.credentials.yaml` 里给一个占位值即可（provider 不校验）。 */
export const FAKE_KEY_ENV = 'ORKEST_E2E_FAKE_LLM_KEY'

/** 给 `startDsh({ dshNative: true, nativeRoute })` 的路由：脚本化 provider 与占位 key。 */
export function fakeRoute(baseURL: string): { readonly yaml: string; readonly credentials: Readonly<Record<string, string>>; readonly ids: readonly string[] } {
  // 假 key 走隔离 home 的凭据层：dsh 子进程环境会剔除名字像凭据的变量，成员拿不到启动环境里的 key（dsh scrubbedParentEnv）。
  return { yaml: fakeRouteYaml(baseURL), credentials: { [FAKE_KEY_ENV]: 'orkest-e2e-fake' }, ids: ['llm-pi-ai', 'agent-default-model'] }
}

/** 所属 profile 用户层里的路由与缺省模型（`llm-pi-ai` / `agent-default-model` 两项，YAML 文本）。 */
export function fakeRouteYaml(baseURL: string): string {
  return `- id: llm-pi-ai
  config:
    providers:
      ${FAKE_PROVIDER}:
        displayName: Fake E2E
        api: openai-completions
        baseURL: ${JSON.stringify(baseURL)}
        apiKeyEnv: ${FAKE_KEY_ENV}
        models:
          - id: ${FAKE_MODEL}
            name: Fake Model
            contextWindow: 65536
            reasoningEfforts:
              low: low
              high: high
- id: agent-default-model
  config:
    provider: ${FAKE_PROVIDER}
    model: ${FAKE_MODEL}
`
}

interface Msg { readonly role?: string; readonly content?: unknown }
const textOf = (m: Msg | undefined): string => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? (m.content as { text?: string }[]).map(p => p.text ?? '').join('') : '')
const MARKER = /\[\[llm:([\w.-]+)\]\]/gu

export async function startFakeLlm(): Promise<FakeLlm> {
  const scripts = new Map<string, readonly LlmStep[]>()
  const log: LlmRequest[] = []
  const server: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => { raw += d.toString() })
    req.on('end', () => {
      void (async () => {
        if (req.url?.endsWith('/chat/completions') !== true) { res.writeHead(404); res.end(); return }
        const r = JSON.parse(raw) as { model?: string; reasoning_effort?: string; stream?: boolean; messages?: Msg[]; tools?: { function?: { name?: string } }[] }
        const msgs = r.messages ?? []
        const tools = (r.tools ?? []).map(t => t.function?.name ?? '')
        let at = -1
        let marker: string | undefined
        for (let i = msgs.length - 1; i >= 0 && marker === undefined; i--) {
          if (msgs[i]?.role !== 'user') continue
          const found = [...textOf(msgs[i]).matchAll(MARKER)].map(m => m[1] as string)
          if (found.length > 0) { at = i; marker = found.at(-1) }
        }
        const step = marker === undefined ? 0 : msgs.slice(at + 1).filter(m => m.role === 'tool').length
        const last = msgs.at(-1)
        log.push({ at: Date.now(), marker, step, tools, model: r.model, reasoningEffort: r.reasoning_effort, lastToolResult: last?.role === 'tool' ? textOf(last) : undefined, body: raw })
        const usage = { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 }
        const chunk = (delta: unknown, finish: string | null = null) => ({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: r.model ?? FAKE_MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const sse = (obj: unknown): void => { res.write(`data: ${JSON.stringify(obj)}\n\n`) }
        const end = (finish: string): void => { sse(chunk({}, finish)); sse({ ...chunk({}), choices: [], usage }); res.write('data: [DONE]\n\n'); res.end() }
        const answer = async (text: string, chunks = 1, delayMs = 0): Promise<void> => {
          const size = Math.max(1, Math.ceil(text.length / chunks))
          for (let i = 0; i < text.length; i += size) {
            sse(chunk({ role: 'assistant', content: text.slice(i, i + size) }))
            if (delayMs > 0) await new Promise(resolve => { setTimeout(resolve, delayMs) })
          }
          end('stop')
        }
        const steps = marker === undefined ? undefined : scripts.get(marker)
        const s = steps?.[step]
        if (marker === undefined) return answer('PONG')
        if (s === undefined) return answer(`DONE ${marker}`)
        if ('tool' in s) {
          const re = new RegExp(s.tool, 'u')
          const name = tools.find(t => re.test(t))
          if (name === undefined) return answer(`NO_TOOL_MATCHING ${s.tool}`)
          sse(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${marker}_${String(step)}_${String(Date.now())}`, type: 'function', function: { name, arguments: JSON.stringify(s.args) } }] }))
          end('tool_calls')
          return undefined
        }
        if ('recall' in s) {
          const earlier = msgs.slice(0, at).map(textOf).join('\n')
          return answer(earlier.includes(s.recall) ? s.yes : s.no)
        }
        if ('sleepMs' in s) {
          await new Promise(resolve => { setTimeout(resolve, s.sleepMs) })
          return answer(s.text)
        }
        return answer(s.text, s.chunks, s.delayMs)
      })().catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
    })
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    baseURL: `http://127.0.0.1:${String(port)}/v1`,
    script(name, steps) { scripts.set(name, steps) },
    requests: () => [...log],
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => { resolve() }) }),
  }
}

/** 真实 provider（用户指定 2026-11-10）：opendesign-go 订阅的 deepseek-v4.1-flash；key 只从启动环境 `OPENDESIGN_GO_API_KEY` 来。 */
export const REAL_KEY_ENV = 'OPENDESIGN_GO_API_KEY'
export const REAL_PROVIDER = 'opendesign-go'
export const REAL_MODEL = 'deepseek-v4.1-flash'
export const REAL_ROUTE = {
  yaml: `- id: llm-pi-ai
  config:
    providers:
      ${REAL_PROVIDER}:
        displayName: OpenDesign Go
        api: openai-completions
        baseURL: https://amr-link.open-design.ai/v1
        apiKeyEnv: ${REAL_KEY_ENV}
        models:
          - { id: ${REAL_MODEL}, name: DeepSeek V4.1 Flash, contextWindow: 1048000, maxTokens: 232000, reasoningEfforts: { low: low, medium: medium, high: high, max: max } }
- id: agent-default-model
  config:
    provider: ${REAL_PROVIDER}
    model: ${REAL_MODEL}
`,
  ids: ['llm-pi-ai', 'agent-default-model'],
  env: { NODE_USE_ENV_PROXY: '1' },
} as const
/** 没有真实 key 时跳过的原因（`undefined` = 可以跑）。 */
export const REAL_SKIP: string | undefined = process.env[REAL_KEY_ENV] === undefined || process.env[REAL_KEY_ENV] === ''
  ? `没有 ${REAL_KEY_ENV}：真实 provider 用例跳过（用 scratchpad 的 with-opendesign-key.sh 包住命令运行）`
  : undefined
