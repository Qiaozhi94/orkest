/**
 * E2E 专用替身（F009 T030）：**只有服务端**的 Evidence 能力，用来把 `task.view` 宿主驱动到各种缺失态。
 * 不是真正的 Evidence 插件（F016）；包名必须是 `@qiaozhi/orkest-evidence`，因为 Core 按已知能力目录的包名精确匹配 loader 条目。
 * 只在 e2e profile 里链接，且只有显式要求的 spec（`useEnv({ capabilityFixture: true })`）才挂它的 row。F016 落地真实包时删掉本替身。
 *
 * 行为由 `ORKEST_E2E_CONTROL` 指向的 JSON 的 `capability` 字段决定：
 * - `mode: 'register'`（缺省）：以契约 v1 登记；`failures: { <贡献名>: <原因> }` 每 200ms 重读并经登记句柄上报；
 * - `mode: 'mismatch'`：以契约 v999 登记（→ incompatible）；
 * - `mode: 'none'`：激活但不登记（→ not_registered）。
 * 没有浏览器半边，所以装上后 availability 为 available / degraded 时页面规则会给出 view_missing——这是本替身的预期。
 *
 * 只用可擦除的 TS 语法、只做类型导入：dsh 直接从源码装载本包。
 */
import { readFileSync } from 'node:fs'

import type { PluginCapabilityDescriptor, PluginCapabilityRegistration, PluginCapabilityRejection } from '@qiaozhi/orkest-contracts'

export const name = '@qiaozhi/orkest-evidence'
export const inject = ['orkestCapabilities'] as const

interface Control { readonly capability?: { readonly mode?: 'register' | 'mismatch' | 'none'; readonly failures?: Record<string, string> } }

function control(): Control['capability'] {
  const path = process.env.ORKEST_E2E_CONTROL
  if (path === undefined) return undefined
  try { return (JSON.parse(readFileSync(path, 'utf8')) as Control).capability } catch { return undefined }
}

interface Host {
  orkestCapabilities: { register(d: PluginCapabilityDescriptor): PluginCapabilityRegistration | PluginCapabilityRejection }
  effect(fn: () => () => void): void
}

export function apply(ctx: Host): void {
  const mode = control()?.mode ?? 'register'
  if (mode === 'none') return
  const reg = ctx.orkestCapabilities.register({
    id: 'evidence', version: '0.0.0-e2e', owner_package: name, contract_version: mode === 'mismatch' ? 999 : 1,
    contributions: [{ name: 'view', kind: 'task.view', required: true }, { name: 'facet', kind: 'task.facet', required: true }, { name: 'outline', kind: 'task.view', required: false }],
  })
  if (!reg.ok) return
  let reported: Record<string, string> = {}
  const sync = (): void => {
    const failures = control()?.failures ?? {}
    for (const n of Object.keys(reported)) if (!(n in failures)) reg.reportContribution(n, { ok: true })
    for (const [n, reason] of Object.entries(failures)) if (reported[n] !== reason) reg.reportContribution(n, { ok: false, reason })
    reported = { ...failures }
  }
  sync()
  ctx.effect(() => { const t = setInterval(sync, 200); return () => { clearInterval(t) } })
}
