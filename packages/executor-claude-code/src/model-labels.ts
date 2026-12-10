/**
 * 模型显示名与 CLI 默认模型（BUG-20261206003）：取自 CLI `initialize` 应答的 `models[]`（与模型目录同一帧，`models.ts`）。
 *
 * CLI 2.1.280 实测（lab，2026-12-06）：
 * - `{ value: 'default', description: 'Opus 5.5 with 1M context · Best for everyday, complex tasks' }`
 * - `{ value: 'opus[1m]', displayName: 'Opus (1M context)', description: 'Opus 5.5 with 1M context · …' }`
 * - `{ value: 'claude-fable-5-1[1m]', displayName: 'Fable', description: 'Fable 5.1 · …' }`
 * - `{ value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5 · …' }`
 *
 * 显示名（用户 2026-12-06 裁决）：取说明里「 · 」之前那段、去掉「 with 1M context」→ `Opus 5.5`；上下文是 1M 的不写，不是 1M 且
 * 写得出大小时写在后面（`Sonnet 5 · 200K`）；没有说明退回 `displayName` 去掉「(1M context)」，再没有就不给（界面退回模型 id）。
 * CLI 默认模型：`default` 项的说明与哪一项相同就是哪一项；对不上或不止一项就不给（不猜，BUG-20261004007）。
 */

/** 一个模型的显示名与默认模型；读不出的不给。 */
export interface ModelLabels {
  readonly labels?: Readonly<Record<string, string>>
  readonly defaultModel?: string
}

interface RawModel { readonly value?: unknown; readonly displayName?: unknown; readonly description?: unknown }

/** 「<名> with <N> context」里的上下文大小；1M 视同不写。 */
const CONTEXT = /\s+with\s+(\S+)\s+context\b/iu
const DISPLAY_CONTEXT = /\s*\((\S+)\s+context\)\s*$/iu

function contextSuffix(size: string | undefined): string {
  if (size === undefined || /^1M$/iu.test(size)) return ''
  return ` · ${size.toUpperCase()}`
}

/**
 * 一项模型的显示名；读不出返回 `undefined`。
 * @param m - `initialize` 应答 `models[]` 的一项。
 */
export function claudeModelLabelOf(m: RawModel): string | undefined {
  if (typeof m.description === 'string') {
    const head = m.description.split(' · ')[0]?.trim() ?? ''
    const context = CONTEXT.exec(head)
    const name = head.replace(CONTEXT, '').trim()
    if (name.length > 0) return `${name}${contextSuffix(context?.[1])}`
  }
  if (typeof m.displayName === 'string') {
    const context = DISPLAY_CONTEXT.exec(m.displayName)
    const name = m.displayName.replace(DISPLAY_CONTEXT, '').trim()
    if (name.length > 0) return `${name}${contextSuffix(context?.[1])}`
  }
  return undefined
}

/**
 * 从 `initialize` 应答里读出各模型的显示名与 CLI 默认模型；读不出返回空对象（不猜）。
 * @param lines - CLI stdout 行。
 */
export function parseInitializeModelLabels(lines: readonly string[]): ModelLabels {
  for (const line of lines) {
    if (!line.includes('control_response')) continue
    try {
      const frame = JSON.parse(line) as { type?: unknown; response?: { subtype?: unknown; response?: { models?: unknown } } }
      if (frame.type !== 'control_response' || frame.response?.subtype !== 'success') continue
      const models = frame.response.response?.models
      if (!Array.isArray(models)) return {}
      const items = models.filter((m): m is RawModel => typeof m === 'object' && m !== null)
      const labels: Record<string, string> = {}
      for (const m of items) {
        if (typeof m.value !== 'string' || m.value.length === 0 || m.value === 'default') continue
        const label = claudeModelLabelOf(m)
        if (label !== undefined) labels[m.value] = label
      }
      const fallback = items.find(m => m.value === 'default')?.description
      const matches = typeof fallback === 'string' && fallback.length > 0
        ? items.filter(m => m.value !== 'default' && typeof m.value === 'string' && m.description === fallback)
        : []
      const defaultModel = matches.length === 1 ? matches[0]?.value as string : undefined
      return { ...(Object.keys(labels).length === 0 ? {} : { labels }), ...(defaultModel === undefined ? {} : { defaultModel }) }
    } catch { /* 不是完整 JSON：看下一行 */ }
  }
  return {}
}
