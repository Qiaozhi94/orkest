/**
 * 模型目录（F041 DQ-003）：取私有 profile 的 ACP 会话回执广告的 `configOptions`——私有 profile 的路由才是成员实际能用的目录。
 *
 * - `model`（category = `model`）按 provider 分组，值是不透明的 JSON `["<provider>","<model>"]`；Orkest 侧的模型 id 是
 *   `<provider>/<model>`（组合标识见 contracts `nativeComboRefOf`，DQ-006）；
 * - `reasoning_effort`（category = `thought_level`）随**当前模型**声明，`""` = provider 缺省（不是一档、不出组合）；
 *   其它模型的档位要先切到该模型再读（只读探测会话里逐个 `set_config_option`）。
 * 纯函数：不读盘、不起进程。
 */

import type { ModelEfforts } from '@qiaozhi/orkest-contracts'

/** 一个广告的模型：Orkest id、provider、模型、显示名与 ACP 原值。 */
export interface AdvertisedModel {
  readonly id: string
  readonly provider: string
  readonly model: string
  readonly label?: string
  /** BUG-20261206003：provider 显示名（ACP 模型选项的分组名，dsh `provider.name`）；没有分组时缺省。 */
  readonly providerLabel?: string
  readonly value: string
}

/** 读出的目录（进 `runtimeInfo`）。 */
export interface NativeCatalog {
  readonly availableModels: readonly string[]
  readonly modelEfforts?: ModelEfforts
  /** 私有 profile `acp` 行的缺省模型（回执的当前值）。 */
  readonly defaultModel?: string
  /** 模型显示名（广告里的 `name`；只供展示，不进标识）。 */
  readonly labels: Readonly<Record<string, string>>
  /** BUG-20261206003：给人看的模型名（{@link nativeModelLabelOf}）与所属 provider 显示名；进运行时信息 `modelLabels` / `modelProviders`。 */
  readonly displayLabels?: Readonly<Record<string, string>>
  readonly providers?: Readonly<Record<string, string>>
}

/** 括号里的上下文大小（`1M`、`256K`、`128k`）。 */
const CONTEXT_SIZE = /^\d+(?:\.\d+)?\s*[KMG]$/iu

/**
 * BUG-20261206003：dsh 广告的模型名 → 给人看的名字。去掉末尾括号（`DeepSeek V4.1 Flash (1M, vision, recommended)` →
 * `DeepSeek V4.1 Flash`）；括号第一项是 1M 以外的上下文大小时写在后面（`… · 256K`，用户裁决：1M 不写）。
 * @param name - ACP 叶子的 `name`。
 */
export function nativeModelLabelOf(name: string): string {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/u.exec(name)
  if (m === null) return name.trim()
  const base = (m[1] ?? '').trim()
  if (base.length === 0) return name.trim()
  const first = (m[2] ?? '').split(',')[0]?.trim() ?? ''
  return CONTEXT_SIZE.test(first) && !/^1\s*M$/iu.test(first) ? `${base} · ${first.replace(/\s+/gu, '').toUpperCase()}` : base
}

interface RawOption { readonly id?: unknown; readonly category?: unknown; readonly currentValue?: unknown; readonly options?: unknown }

function optionOf(configOptions: unknown, category: string): RawOption | undefined {
  if (!Array.isArray(configOptions)) return undefined
  return (configOptions as RawOption[]).find(o => typeof o === 'object' && o !== null && o.category === category)
}

/** select 的取值（分组的展平；ACP `SessionConfigSelectGroup`）；叶子带上所在分组的名字（dsh 的分组 = provider）。 */
function leavesOf(options: unknown, groupName?: string): { readonly value: string; readonly name?: string; readonly group?: string }[] {
  if (!Array.isArray(options)) return []
  return options.flatMap((o: unknown) => {
    if (typeof o !== 'object' || o === null) return []
    const item = o as { value?: unknown; name?: unknown; options?: unknown }
    if (Array.isArray(item.options)) return leavesOf(item.options, typeof item.name === 'string' && item.name.length > 0 ? item.name : groupName)
    return typeof item.value === 'string'
      ? [{ value: item.value, ...(typeof item.name === 'string' ? { name: item.name } : {}), ...(groupName === undefined ? {} : { group: groupName }) }]
      : []
  })
}

/**
 * ACP 模型值 → Orkest 模型 id；不是 `["<provider>","<model>"]` 返回 undefined（不猜）。
 * @param value - ACP 原值。
 */
export function orkestModelOf(value: string): string | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return undefined }
  if (!Array.isArray(parsed) || parsed.length !== 2) return undefined
  const [provider, model] = parsed as unknown[]
  if (typeof provider !== 'string' || typeof model !== 'string' || provider.length === 0 || model.length === 0 || provider.includes('/')) return undefined
  return `${provider}/${model}`
}

/** 广告的全部模型（按广告顺序）。 */
export function advertisedModelsOf(configOptions: unknown): AdvertisedModel[] {
  return leavesOf(optionOf(configOptions, 'model')?.options).flatMap(leaf => {
    const id = orkestModelOf(leaf.value)
    if (id === undefined) return []
    const slash = id.indexOf('/')
    return [{ id, provider: id.slice(0, slash), model: id.slice(slash + 1), value: leaf.value, ...(leaf.name === undefined ? {} : { label: leaf.name }), ...(leaf.group === undefined ? {} : { providerLabel: leaf.group }) }]
  })
}

/** 回执的当前模型（Orkest id）。 */
export function currentModelOf(configOptions: unknown): string | undefined {
  const current = optionOf(configOptions, 'model')?.currentValue
  return typeof current === 'string' ? orkestModelOf(current) : undefined
}

/** 当前模型广告的深度档位（去掉 `""` = provider 缺省）。 */
export function effortsOf(configOptions: unknown): string[] {
  return leavesOf(optionOf(configOptions, 'thought_level')?.options).map(l => l.value).filter(v => v.length > 0)
}

/**
 * Orkest 模型 id → 广告里的 ACP 原值；不在广告里返回 undefined（不拼一个 dsh 没广告的值）。
 * @param model - `<provider>/<model>`。
 * @param configOptions - 会话当前的 `configOptions`。
 */
export function acpModelValueOf(model: string, configOptions: unknown): string | undefined {
  return advertisedModelsOf(configOptions).find(m => m.id === model)?.value
}

/**
 * 由若干份回执合成目录：模型清单与缺省模型取第一份；每份给出它当前模型的深度档位（同一模型多份时取先到的）。
 * 没有档位的模型不进 `modelEfforts`（缺键 = 没有可选深度，不猜）。
 * @param readings - 只读探测会话里依次读到的 `configOptions`（`session/new` 回执在前，其后逐个切模型的回执）。
 */
export function catalogOf(readings: readonly unknown[]): NativeCatalog {
  const models = advertisedModelsOf(readings[0])
  const efforts: Record<string, { efforts: string[]; defaultEffort?: string }> = {}
  for (const reading of readings) {
    const current = currentModelOf(reading)
    if (current === undefined || current in efforts) continue
    const values = effortsOf(reading)
    const selected = optionOf(reading, 'thought_level')?.currentValue
    efforts[current] = { efforts: values, ...(typeof selected === 'string' && values.includes(selected) ? { defaultEffort: selected } : {}) }
  }
  const modelEfforts: ModelEfforts = Object.fromEntries(models.filter(m => (efforts[m.id]?.efforts.length ?? 0) > 0).map(m => [m.id, efforts[m.id] as { efforts: string[] }]))
  const defaultModel = currentModelOf(readings[0])
  return {
    availableModels: models.map(m => m.id),
    ...(Object.keys(modelEfforts).length === 0 ? {} : { modelEfforts }),
    ...(defaultModel === undefined || !models.some(m => m.id === defaultModel) ? {} : { defaultModel }),
    labels: Object.fromEntries(models.filter(m => m.label !== undefined).map(m => [m.id, m.label as string])),
    displayLabels: Object.fromEntries(models.filter(m => m.label !== undefined).map(m => [m.id, nativeModelLabelOf(m.label as string)])),
    providers: Object.fromEntries(models.filter(m => m.providerLabel !== undefined).map(m => [m.id, m.providerLabel as string])),
  }
}
