/**
 * provider 路由同步（F041 design §2.3 第 (1) 项、DQ-001）：每次拉起前从所属 profile 的生效配置读 `llm-pi-ai.providers`，
 * 写进私有 profile 的补丁层。路由是非机密配置（baseURL、模型、`apiKeyEnv` 引用）；**密钥经 `DSH_HOME` 级凭据层解析**，
 * 不注入、不链接、不复制（#9）。
 *
 * 某个 provider 在配置里写了字面密钥（`apiKey` 一类字段、名字带凭据词的请求头取字面值、URL 里的凭据查询参数或用户名口令，F041-CODE-004）：**只跳过该 provider** 并给出原因
 * （Orkest 不复制密钥），不让整个执行器不可用。所属 profile 的 dump 只在内存里解析（不写日志、不落盘，F041-DOC-012）。
 */

import { JsExpr, configOf } from './dump-config.ts'
import type { DumpRow } from './dump-config.ts'
import { ACP_TEMPLATE_DEFAULT } from './member-patches.ts'
import type { MemberRoutes } from './member-patches.ts'

/** 跳过的 provider 与原因。 */
export interface SkippedProvider {
  readonly provider: string
  readonly reason: string
}

export interface RouteSync extends MemberRoutes {
  readonly skipped: readonly SkippedProvider[]
}

/**
 * 宿主凭据服务里**不带值**的那一半（dsh `ctx.credentials.describe`：`{ configured, source?, writable }`，结构上没有放值的位置）。
 * 本包只用它判断 key 的生效层，从不调 `resolve` / `readRecord`，也不读 `.credentials.yaml`（#9）。
 */
export interface CredentialDescriber {
  describe(ref: string): Promise<{ readonly configured: boolean; readonly source?: string }>
}

/** dsh `credentials-local` 的「启动环境」层名（成员进程拿不到这一层：`ctx.subprocess` 清掉凭据形变量，design §2.3）。 */
export const ENV_SOURCE = 'env'

/** key 只取自启动环境变量时的执行器说明（运行时面原生页原样展示；不把 provider 标成不可用）。 */
export const ENV_ONLY_KEY_NOTE = (provider: string): string => `${provider} 的 key 取自启动环境变量；dsh 成员进程读不到环境变量（dsh 会在子进程里清掉），若未在 dsh 设置里保存该 key，派给它会失败`

/** 合法的凭据引用名（与 dsh `credentialRef` 同一语法；不合语法的名字没有可查的引用）。 */
const REF_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** 已同步 provider 的 `apiKeyEnv` 引用名（只有名字，没有值）。 */
export function keyRefsOf(routes: Pick<RouteSync, 'providers'>): { readonly provider: string; readonly ref: string }[] {
  return Object.entries(routes.providers).flatMap(([provider, profile]) => {
    const ref = typeof profile === 'object' && profile !== null ? (profile as { apiKeyEnv?: unknown }).apiKeyEnv : undefined
    return typeof ref === 'string' && REF_NAME.test(ref) ? [{ provider, ref }] : []
  })
}

/**
 * 哪些已同步 provider 的 key 生效层是启动环境（只问来源层，不取值）。凭据服务不在或问不出来 → 不算（只是少一条提示，不影响可用性）。
 * @param routes - 本次同步的路由。
 * @param credentials - 宿主凭据服务的 describe 一半；没有 = 不判。
 */
export async function envOnlyKeyProviders(routes: Pick<RouteSync, 'providers'>, credentials: CredentialDescriber | undefined): Promise<string[]> {
  if (credentials === undefined) return []
  const hits = await Promise.all(keyRefsOf(routes).map(async ({ provider, ref }) => {
    try {
      return (await credentials.describe(ref)).source === ENV_SOURCE ? provider : undefined
    } catch {
      return undefined
    }
  }))
  return hits.filter((p): p is string => p !== undefined)
}

/** 跳过原因（运行时面原样展示）。 */
export const LITERAL_KEY_REASON = '该 provider 的密钥写在配置里，Orkest 不复制；请在 dsh 设置里保存该 key（写入 <DSH_HOME>/.credentials.yaml）——dsh 成员进程读不到启动环境变量'

/** 字段名是密钥本身（`apiKeyEnv` 是引用名，不算）。 */
const SECRET_FIELD = /^(?:api[-_]?key|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|password|authorization|bearer)$/iu
/**
 * 请求头名带凭据（名字里含任一词即算，不分大小写；F041-CODE-004：`Ocp-Apim-Subscription-Key`、`X-Auth` 这类自定义头）。
 * 宁可多判：多判只让该 provider 被跳过并写原因，漏判则密钥被原样复制进私有 profile 补丁层。
 */
const SECRET_HEADER = /key|token|secret|auth|password|passwd|signature|cookie|session|credential/iu
/** URL 查询参数名带凭据（`?key=`、`api_key=`、`token=`、`sig=`、`signature=`、`access_token=`……；Azure Functions 的 `code=`）。 */
const SECRET_QUERY = /key|token|secret|auth|password|passwd|signature|session|credential|^sig$|^code$/iu

/** URL 字符串里有没有字面密钥：带凭据名的非空查询参数，或用户名 / 口令（只判、不取值）。 */
function urlHasSecret(value: string): boolean {
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(value)) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.username !== '' || url.password !== '') return true
  return [...url.searchParams].some(([name, v]) => SECRET_QUERY.test(name) && v !== '')
}

/** 配置里有没有字面密钥（字符串字面值；`!!js` 表达式不是字面值）：密钥字段、凭据请求头、URL 里的凭据查询参数 / 用户名口令。 */
export function hasLiteralSecret(value: unknown, key = ''): boolean {
  if (typeof value === 'string') return (SECRET_FIELD.test(key) && value.length > 0) || urlHasSecret(value)
  if (value instanceof JsExpr || value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => hasLiteralSecret(item))
  return Object.entries(value as Record<string, unknown>).some(([k, v]) => {
    if (k.toLowerCase() === 'headers' && typeof v === 'object' && v !== null && !(v instanceof JsExpr)) {
      if (Object.entries(v as Record<string, unknown>).some(([name, h]) => SECRET_HEADER.test(name) && typeof h === 'string' && h.length > 0)) return true
    }
    return hasLiteralSecret(v, k)
  })
}

/**
 * 所属 profile 的路由 → 私有 profile 的路由。
 * @param ownerRows - 所属 profile 的 dump 行。
 */
export function routesOf(ownerRows: readonly DumpRow[]): RouteSync {
  const config = configOf(ownerRows, 'llm-pi-ai').config
  const raw = typeof config === 'object' && config !== null ? (config as { providers?: unknown }).providers : undefined
  const providers: Record<string, unknown> = {}
  const skipped: SkippedProvider[] = []
  if (typeof raw === 'object' && raw !== null && !(raw instanceof JsExpr)) {
    for (const [provider, profile] of Object.entries(raw as Record<string, unknown>)) {
      if (hasLiteralSecret(profile)) skipped.push({ provider, reason: LITERAL_KEY_REASON })
      else providers[provider] = profile
    }
  }
  const preferred = configOf(ownerRows, 'agent-default-model').config as { provider?: unknown; model?: unknown } | undefined
  const usable = typeof preferred?.provider === 'string' && typeof preferred.model === 'string' && !skipped.some(s => s.provider === preferred.provider)
  const acp = usable ? { provider: preferred.provider as string, model: preferred.model as string } : { ...ACP_TEMPLATE_DEFAULT }
  return { providers, acp, skipped }
}
