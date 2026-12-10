/**
 * agy 的只读探测（F047 FR-003 / FR-004 / FR-008、NFR-004、design §2 `probe.ts`）。
 *
 * 与成员**同一套拉起参数**（#42），只经 `createReadOnlyClient`（类型上发不出对话）：握手 → 服务名与能力形状核验 → `session/new`
 * （`-32000 Authentication required` = 未登录；成功但无 `_meta.antigravity.tier` = 已登录未引导）→ `configOptions` 形状核验 →
 * 逐模型 `set_config_option model` 读各自的 `thought_level`（深度目录）→ `session/close` → 结束进程 → 删私有目录里该会话的痕迹
 * （`conversations/<id>.db*`、`brain/<id>/`、`annotations/<id>.*`、`presence/<id>.*`；共享摘要库无法逐条清除，接受残留，F047-DOC-009）。
 * 进程一律经 runner（底层 `ctx.subprocess`，#1），本文件没有 spawn。
 */

import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { ModelEfforts } from '@qiaozhi/orkest-contracts'
import { configOptionOf, createReadOnlyClient } from '@qiaozhi/orkest-executor-acp'
import type { AcpProcessLike, AcpReadOnlyClient } from '@qiaozhi/orkest-executor-acp'

/** `initialize` 回执的服务名（R-010：Antigravity ACP Server）。 */
export const AGY_ACP_AGENT_NAME = 'Antigravity ACP Server'
/** 只读探测的每步时限（冷启动握手与 `session/new` 要联网）。 */
export const PROBE_STEP_MS = 60_000
/** ACP 未登录的错误码（R-010 `gdir`：`-32000 Authentication required`）。 */
export const AUTH_REQUIRED_CODE = -32000

/** UX-003 原文。 */
export const SIGNED_OUT_COPY = '未登录（Orkest 专用的 agy 目录需要单独登录一次）'
export const ONBOARDING_COPY = '需要完成首次引导（当前只有免费层模型）'

/** 探测读到的模型目录。 */
export interface AgyCatalog {
  readonly availableModels: readonly string[]
  readonly modelEfforts: ModelEfforts
  readonly defaultModel?: string
}

export type ProbeReading =
  | { readonly kind: 'online'; readonly tier: string; readonly catalog: AgyCatalog }
  | { readonly kind: 'not_signed_in' }
  | { readonly kind: 'needs_onboarding' }
  | { readonly kind: 'incompatible'; readonly missing: readonly string[] }

/** 握手核对：不是 Antigravity ACP Server 即返回原因。 */
export function agentInfoMismatch(info: { readonly name?: string; readonly version?: string } | undefined): string | undefined {
  return info?.name === AGY_ACP_AGENT_NAME ? undefined : `握手回执的服务名不是 ${AGY_ACP_AGENT_NAME}（收到 ${info?.name ?? '未给出'}）：agy 路径不对或协议已变，不建会话`
}

/** ACP 能力形状里缺的项（`loadSession`、`sessionCapabilities.resume`）。 */
function missingCapabilities(capabilities: unknown): string[] {
  const caps = (capabilities ?? {}) as { loadSession?: unknown; sessionCapabilities?: { resume?: unknown } | null }
  const missing: string[] = []
  if (caps.loadSession !== true) missing.push('loadSession')
  if (caps.sessionCapabilities?.resume === undefined || caps.sessionCapabilities.resume === null) missing.push('sessionCapabilities.resume')
  return missing
}

/** `configOptions` 里缺的项（model / thought_level / mode 三类，`mode` 须含 `default`）。 */
function missingConfig(configOptions: unknown): string[] {
  const missing: string[] = []
  for (const category of ['model', 'thought_level', 'mode']) if (configOptionOf(configOptions, category) === undefined) missing.push(`configOptions.${category}`)
  const mode = configOptionOf(configOptions, 'mode')
  if (mode !== undefined && !mode.values.includes('default')) missing.push('mode = default')
  return missing
}

function tierOf(meta: unknown): string | undefined {
  const name = (meta as { antigravity?: { tier?: { name?: unknown } } } | undefined)?.antigravity?.tier?.name
  return typeof name === 'string' && name.length > 0 ? name : undefined
}

const isAuthRequired = (error: unknown): boolean => (error as { code?: unknown } | undefined)?.code === AUTH_REQUIRED_CODE

/** 逐模型读深度：当前模型取会话回执，其余模型 `set_config_option model` 后读 `thought_level`（没有该项 = 空数组，不是缺键）。 */
async function catalogOf(client: AcpReadOnlyClient, sessionId: string, configOptions: unknown): Promise<AgyCatalog> {
  const model = configOptionOf(configOptions, 'model')
  if (model === undefined) return { availableModels: [], modelEfforts: {} }
  const efforts: Record<string, { efforts: readonly string[] }> = {}
  if (model.currentValue !== undefined) efforts[model.currentValue] = { efforts: configOptionOf(configOptions, 'thought_level')?.values ?? [] }
  for (const value of model.values) {
    if (efforts[value] !== undefined) continue
    const after = await client.setConfigOption(sessionId, model.id, value)
    efforts[value] = { efforts: configOptionOf(after, 'thought_level')?.values ?? [] }
  }
  return {
    availableModels: model.values,
    modelEfforts: Object.fromEntries(model.values.map(v => [v, efforts[v] ?? { efforts: [] }])),
    ...(model.currentValue === undefined ? {} : { defaultModel: model.currentValue }),
  }
}

/**
 * 删私有目录里某个会话的痕迹（只删以该会话 id 命名的条目，别的会话不动）。
 * @returns 删掉的条目数。
 */
export async function removeSessionTraces(geminiDir: string, sessionId: string): Promise<number> {
  if (!/^[A-Za-z0-9_-]+$/u.test(sessionId)) return 0 // 会话 id 进路径：不是安全字符即不删
  const root = join(geminiDir, 'antigravity-cli')
  let removed = 0
  for (const sub of ['conversations', 'brain', 'annotations', 'presence']) {
    let names: string[]
    try { names = await readdir(join(root, sub)) } catch { continue }
    for (const name of names) {
      if (name !== sessionId && !name.startsWith(`${sessionId}.`)) continue
      await rm(join(root, sub, name), { recursive: true, force: true })
      removed += 1
    }
  }
  return removed
}

/**
 * 跑一次只读探测会话。
 * @param proc - 已按成员同一套参数拉起的进程（调用方经 runner 拉起）。
 * @param geminiDir - 私有 `.gemini`（删痕迹用）。
 * @param cwd - 探测会话的工作目录。
 * @returns 读数；握手服务名不符或能力形状不符即 `incompatible`。
 * @throws 协议失败（超时、进程退出、非认证错误）。
 */
export async function readProbe(proc: AcpProcessLike, geminiDir: string, cwd: string, stepMs: number = PROBE_STEP_MS): Promise<ProbeReading> {
  await sweepProbeSessions(geminiDir)
  const client = createReadOnlyClient(proc, stepMs, 'agy 只读探测')
  let sessionId: string | undefined
  try {
    const init = await client.initialize()
    const mismatch = agentInfoMismatch(init.agentInfo)
    if (mismatch !== undefined) return { kind: 'incompatible', missing: [`服务名（${init.agentInfo?.name ?? '未给出'}，应为 ${AGY_ACP_AGENT_NAME}）`] }
    const caps = missingCapabilities(init.agentCapabilities)
    if (caps.length > 0) return { kind: 'incompatible', missing: caps }
    let created: Awaited<ReturnType<AcpReadOnlyClient['newSession']>>
    try {
      created = await client.newSession(cwd)
    } catch (error) {
      if (isAuthRequired(error)) return { kind: 'not_signed_in' }
      throw error
    }
    sessionId = created.sessionId
    await recordProbeSession(geminiDir, sessionId)
    const tier = tierOf(created.meta)
    if (tier === undefined) return { kind: 'needs_onboarding' }
    const config = missingConfig(created.configOptions)
    if (config.length > 0) return { kind: 'incompatible', missing: config }
    return { kind: 'online', tier, catalog: await catalogOf(client, sessionId, created.configOptions) }
  } finally {
    if (sessionId !== undefined) await client.closeSession(sessionId).catch(() => undefined)
    await client.close()
    if (sessionId !== undefined) {
      const id = sessionId
      await removeSessionTraces(geminiDir, id).then(() => forgetProbeSessions(geminiDir, [id]), () => undefined)
    }
  }
}

/**
 * 探测会话账本（F047-CODE-015，同静默失效 #42 的「建出即记、三路径删、启动补删」）：探测会话 id 在 `session/new` 返回即记进私有 HOME
 * 下的 {@link PROBE_LEDGER}（在 `.gemini` 之外，不进内容核验），删掉痕迹后从账本去掉；探测途中进程被杀而没删成的，下一次探测开始前补删。
 */
export const PROBE_LEDGER = 'orkest-probe-sessions.json'
const ledgerOf = (geminiDir: string): string => join(dirname(geminiDir), PROBE_LEDGER)

async function readLedger(geminiDir: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(ledgerOf(geminiDir), 'utf8')) as unknown
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

async function writeLedger(geminiDir: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) { await rm(ledgerOf(geminiDir), { force: true }); return }
  await writeFile(ledgerOf(geminiDir), JSON.stringify([...new Set(ids)]), { mode: 0o600 })
}

async function recordProbeSession(geminiDir: string, sessionId: string): Promise<void> {
  await writeLedger(geminiDir, [...(await readLedger(geminiDir)), sessionId]).catch(() => undefined)
}

async function forgetProbeSessions(geminiDir: string, ids: readonly string[]): Promise<void> {
  const left = (await readLedger(geminiDir)).filter(x => !ids.includes(x))
  await writeLedger(geminiDir, left).catch(() => undefined)
}

/** 补删账本里上次没删成的探测会话痕迹；删成的从账本去掉。返回补删的会话数。 */
export async function sweepProbeSessions(geminiDir: string): Promise<number> {
  const ids = await readLedger(geminiDir)
  const done: string[] = []
  for (const id of ids) {
    try { await removeSessionTraces(geminiDir, id); done.push(id) } catch { /* 留到下次 */ }
  }
  if (done.length > 0) await forgetProbeSessions(geminiDir, done)
  return done.length
}
