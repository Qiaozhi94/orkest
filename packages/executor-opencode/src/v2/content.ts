/**
 * OpenCode 2.x 的 `OPENCODE_CONFIG_CONTENT` 构造（F040-CODE-001）：调用方 / 宿主的 content 与审批注入在**同一份文档**里，
 * 2.1.1 按键序生成规则、`findLast` 判定，所以注入的键必须排在调用方的键**之后**（同名键先删再写到末尾）——原来的深合并让
 * 已有键留在原位，调用方的 `"*": "allow"`、别名键（`shell` / `subagent`）、`tools["*"]` 就会排到注入之后压过它。
 * 同一文档里会**整条替换**注入的写法（顶层 `agents` / `mode`、`permissions` 数组）无法排序压过，直接不可用（fail closed）。
 */

import { isolationUnavailable } from './config-sources.ts'
import { parseJsonc } from './jsonc.ts'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 同一文档里会整条替换 / 排在注入之后的顶层键（2.1.1：`mode.X` / `agents.X` 替换 `agent.X`，`permissions` 规则排在 `permission` 之后）。 */
export const CONTENT_FORBIDDEN_KEYS = ['agents', 'mode', 'permissions'] as const

/** 把 `over` 的键写到 `base` 之后（同名键先删再写，保证排在末尾）；`base` 是字符串权限时按 `{"*": 值}` 处理。 */
function putLast(base: unknown, over: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = typeof base === 'string' ? { '*': base } : isObject(base) ? { ...base } : {}
  for (const [key, value] of Object.entries(over)) {
    delete out[key]
    out[key] = value
  }
  return out
}

/**
 * @param callerContent - 调用方 / 宿主的 `OPENCODE_CONFIG_CONTENT`（可缺省）。
 * @param injection - `buildInjectionV2` 的产物（`permission` / `tools` / `agent`）。
 * @throws ExecutorServiceError 解析失败、不是对象，或用了会整条替换注入的写法。
 */
export function buildContentV2(callerContent: string | undefined, injection: Readonly<Record<string, unknown>>): Record<string, unknown> {
  let caller: unknown = {}
  if (callerContent !== undefined && callerContent.trim() !== '') {
    try {
      caller = parseJsonc(callerContent)
    } catch (error) {
      throw isolationUnavailable(`OPENCODE_CONFIG_CONTENT 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (!isObject(caller)) throw isolationUnavailable('OPENCODE_CONFIG_CONTENT 不是 JSON 对象')
  const forbidden = CONTENT_FORBIDDEN_KEYS.find(key => Object.hasOwn(caller as object, key))
  if (forbidden !== undefined) throw isolationUnavailable(`OPENCODE_CONFIG_CONTENT 里有「${forbidden}」：它在同一份配置里会整条替换或排在审批注入之后，无法保证审批生效`)
  const out: Record<string, unknown> = { ...caller }
  for (const key of ['permission', 'tools'] as const) if (isObject(injection[key])) out[key] = putLast(caller[key], injection[key])
  const callerAgents = isObject(caller['agent']) ? caller['agent'] : {}
  const agents: Record<string, unknown> = { ...callerAgents }
  for (const [name, inj] of Object.entries(isObject(injection['agent']) ? injection['agent'] : {})) {
    if (!isObject(inj)) continue
    const prior = isObject(callerAgents[name]) ? callerAgents[name] : {}
    if (Object.hasOwn(prior, 'permissions')) throw isolationUnavailable(`OPENCODE_CONFIG_CONTENT 里 agent「${name}」用了「permissions」（排在注入的 permission 之后），无法保证审批生效`)
    const entry: Record<string, unknown> = { ...prior, ...(inj['mode'] === undefined ? {} : { mode: inj['mode'] }) }
    for (const key of ['permission', 'tools'] as const) if (isObject(inj[key])) entry[key] = putLast(prior[key], inj[key])
    // agent 规则 Map 先放 tools、同名键留在 tools 的原位：调用方 tools 里与注入 permission 同名的键（write / patch 记作 edit）会把注入钉在前面，删掉。
    if (isObject(prior['tools']) && isObject(inj['permission'])) {
      const injected = new Set(Object.keys(inj['permission']))
      const kept = Object.fromEntries(Object.entries(prior['tools']).filter(([key]) => !injected.has(key === 'write' || key === 'patch' ? 'edit' : key)))
      if (Object.keys(kept).length === 0) delete entry['tools']
      else entry['tools'] = kept
    }
    agents[name] = entry
  }
  out['agent'] = agents
  for (const [key, value] of Object.entries(injection)) if (key !== 'permission' && key !== 'tools' && key !== 'agent') out[key] = value
  return out
}
