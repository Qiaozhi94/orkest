/**
 * F055（F055-CODE-002 / 003 / 005）：Core 生命周期服务与 dsh 宿主基础设施的桥接层。
 * 严格遵守静默失效清单 #1（零 child_process，全部子进程经 ctx.subprocess）与 #5（跨插件只经宿主服务接口）。
 */

import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import { cliFamilyOfExecutor } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, RuntimeService } from '@qiaozhi/orkest-contracts'

import type { NamespaceWriteSpec, SettingsBridgePort } from './cli-attach-flow.ts'
import type { PathProbeOutcome } from './cli-path-verifier.ts'

export interface HostSettingsDescriptor {
  readonly ns: string
  readonly revision: number
  readonly value?: unknown
}

export interface HostSettingsLike {
  readonly writable?: boolean
  readonly readOnly?: boolean
  describe(options?: { readonly redactSecrets?: boolean }): readonly HostSettingsDescriptor[]
  mutate(
    ns: string,
    ops: readonly ({ readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown } | { readonly op: 'unset'; readonly path: readonly string[] })[],
    expectedRevision?: number,
  ): Promise<void>
}

export interface HostSubprocessStreamLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown
  once(event: 'end' | 'close' | 'error', listener: (...args: unknown[]) => void): unknown
}

export interface HostSubprocessHandleLike {
  readonly stdout: HostSubprocessStreamLike | undefined
  readonly collected?: { readonly stderr?: { readFrom(fromByte: number): { readonly text: string } } }
  readonly done: Promise<{ readonly exitCode: number | null }>
  terminate(): void
}

export interface HostSubprocessLike {
  spawn(spec: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly stdio: { readonly stdin: 'ignore'; readonly stdout: 'pipe'; readonly stderr: { readonly maxBytes: number } }
    readonly graceMs: number
    readonly signal?: AbortSignal
    readonly env?: Record<string, string | undefined>
  }): HostSubprocessHandleLike
}

export interface CliHostServices {
  readonly getSettings?: () => HostSettingsLike | undefined
  readonly getSubprocess?: () => HostSubprocessLike | undefined
  readonly getLoader?: () => unknown
  readonly getProfileDir?: () => string | undefined
}

const FAMILY_SETTING_MAP: Readonly<Record<string, { readonly ns: string; readonly field: string }>> = {
  codex: { ns: 'orkest-executor-codex', field: 'cliPath' },
  'claude-code': { ns: 'orkest-executor-claude-code', field: 'cliPath' },
  opencode: { ns: 'orkest-executor-opencode', field: 'binary' },
  zcode: { ns: 'orkest-executor-zcode', field: 'binary' },
  agy: { ns: 'orkest-executor-agy', field: 'binary' },
}

export const RUNNER_LOCAL_NS = 'orkest-runner-local'

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 按直接键或点分路径读取嵌套对象属性。 */
export function readFieldPath(values: Readonly<Record<string, unknown>>, field: string): unknown {
  if (Object.hasOwn(values, field)) return values[field]
  const parts = field.split('.').filter(Boolean)
  let cur: unknown = values
  for (const part of parts) {
    if (!isPlainRecord(cur)) return undefined
    cur = cur[part]
  }
  return cur
}

/** 适配 dsh `ctx.settings` 到 F055 `SettingsBridgePort`。 */
export function createHostSettingsBridge(getSettings: () => HostSettingsLike | undefined): SettingsBridgePort {
  const describeOne = (ns: string): HostSettingsDescriptor | undefined => {
    const svc = getSettings()
    if (svc === undefined) return undefined
    return svc.describe({ redactSecrets: true }).find(d => d.ns === ns)
  }

  return {
    async readRevision(namespace) {
      const desc = describeOne(namespace)
      if (desc === undefined) throw new Error(`设置命名空间 ${namespace} 未处于运行状态`)
      return { revision: desc.revision, values: isPlainRecord(desc.value) ? desc.value : {} }
    },
    async writeField(namespace, field, value, expectedRevision) {
      const svc = getSettings()
      if (svc === undefined) return { ok: false, code: 'unavailable', reason: '宿主设置服务未就绪' }
      if (svc.writable === false || svc.readOnly === true) {
        return { ok: false, code: 'config_locked', reason: '当前宿主配置为只读或受锁定，无法写入设置' }
      }
      const path = field.split('.').filter(Boolean)
      const op = value === undefined
        ? { op: 'unset' as const, path }
        : { op: 'set' as const, path, value }
      try {
        await svc.mutate(namespace, [op], expectedRevision)
      } catch (err) {
        const code = (err as { readonly code?: unknown } | null)?.code === 'SETTINGS_CONFLICT' ? 'revision_conflict' : 'settings_rejected'
        const reason = err instanceof Error ? err.message : String(err)
        return { ok: false, code, reason }
      }
      try {
        const next = describeOne(namespace)
        if (next === undefined) {
          return { ok: false, code: 'write_outcome_unknown', reason: `宿主设置 ${namespace} 已提交写入但回执缺失，实际状态未知` }
        }
        const actual = isPlainRecord(next.value) ? readFieldPath(next.value, field) : undefined
        const valueMatches = value === undefined ? actual === undefined : JSON.stringify(actual) === JSON.stringify(value)
        if ((expectedRevision !== undefined && next.revision !== expectedRevision + 1) || !valueMatches) {
          return {
            ok: false,
            code: 'write_outcome_unknown',
            reason: `宿主设置 ${namespace} 写入后修订或值与本次计划不符（可能已被其他客户端并发改写），无法确认写入归属`,
          }
        }
        return { ok: true, revision: next.revision }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return { ok: false, code: 'write_outcome_unknown', reason: `宿主设置 ${namespace} 已提交写入但回执读取失败：${reason}` }
      }
    },
  }
}

/** 经 `ctx.subprocess` 执行只读命令（用于路径 `--version` 探测及凭据退出命令，零 `child_process`）。 */
export function createSubprocessRunner(
  getSubprocess: () => HostSubprocessLike | undefined,
  cwd: () => string = () => tmpdir(),
): (argv: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string | undefined>>) => Promise<PathProbeOutcome> {
  return async (argv, timeoutMs, env) => {
    const sub = getSubprocess()
    if (sub === undefined) {
      return { exitCode: null, stdout: '', stderr: 'subprocess 服务未就绪' }
    }
    const ac = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      ac.abort(new Error('timeout'))
    }, timeoutMs)
    timer.unref?.()
    const chunks: Uint8Array[] = []
    try {
      const handle = sub.spawn({
        argv,
        cwd: cwd(),
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 16 * 1024 } },
        graceMs: 1_000,
        signal: ac.signal,
        ...(env === undefined ? {} : { env: { ...env } }),
      })
      const stdoutDone = handle.stdout === undefined
        ? Promise.resolve()
        : new Promise<void>(resolve => {
          handle.stdout!.on('data', chunk => { chunks.push(chunk) })
          handle.stdout!.once('end', () => { resolve() })
          handle.stdout!.once('close', () => { resolve() })
          handle.stdout!.once('error', () => { resolve() })
        })
      const done = await handle.done
      await stdoutDone
      const stdout = Buffer.concat(chunks).toString('utf8')
      const stderr = handle.collected?.stderr?.readFrom(0).text ?? ''
      return { exitCode: done.exitCode, ...(timedOut ? { timedOut: true } : {}), stdout, stderr }
    } finally {
      clearTimeout(timer)
    }
  }
}

/** F055-CODE-002：在路径核验阶段捕获目标家族相关的宿主设置修订基线。 */
export async function readRelevantConfigRevisions(
  settings: SettingsBridgePort,
  familyId: string,
): Promise<Readonly<Record<string, number>>> {
  const revisions: Record<string, number> = {}
  try {
    const runner = await settings.readRevision(RUNNER_LOCAL_NS)
    revisions[RUNNER_LOCAL_NS] = runner.revision
  } catch { /* 命名空间未运行 */ }
  const fallback = FAMILY_SETTING_MAP[familyId]
  if (fallback !== undefined) {
    try {
      const ns = await settings.readRevision(fallback.ns)
      revisions[fallback.ns] = ns.revision
    } catch { /* 家族独立命名空间未运行 */ }
  }
  return revisions
}

export type ResolveNamespaceWritesResult =
  | { readonly ok: true; readonly writes: readonly NamespaceWriteSpec[] }
  | { readonly ok: false; readonly code: 'settings_unavailable'; readonly reason: string }

/** 根据目标家族与模式推导默认宿主设置写入项（优先写 `orkest-runner-local.cliPaths.<familyId>`）。 */
export async function resolveDefaultNamespaceWrites(
  input: { readonly familyId: string; readonly mode: 'auto' | 'manual'; readonly path?: string },
  settings: SettingsBridgePort,
  baselineRevisions?: Readonly<Record<string, number>>,
): Promise<ResolveNamespaceWritesResult> {
  try {
    const runner = await settings.readRevision(RUNNER_LOCAL_NS)
    const baseRev = baselineRevisions?.[RUNNER_LOCAL_NS] ?? runner.revision
    if (input.mode === 'manual' && input.path !== undefined && input.path.trim().length > 0) {
      return { ok: true, writes: [{ namespace: RUNNER_LOCAL_NS, field: `cliPaths.${input.familyId}`, value: input.path, baselineRevision: baseRev }] }
    }
    const existing = readFieldPath(runner.values, `cliPaths.${input.familyId}`)
    if (input.mode === 'auto' && typeof existing === 'string' && existing.length > 0) {
      return { ok: true, writes: [{ namespace: RUNNER_LOCAL_NS, field: `cliPaths.${input.familyId}`, value: undefined, baselineRevision: baseRev }] }
    }
    return { ok: true, writes: [] }
  } catch {
    const fallback = FAMILY_SETTING_MAP[input.familyId]
    if (fallback !== undefined) {
      try {
        const ns = await settings.readRevision(fallback.ns)
        const baseRev = baselineRevisions?.[fallback.ns] ?? ns.revision
        const val = input.mode === 'manual' ? input.path : undefined
        return { ok: true, writes: [{ namespace: fallback.ns, field: fallback.field, value: val, baselineRevision: baseRev }] }
      } catch { /* fall through to unavailable */ }
    }
    // F055-CODE-002：设置命名空间全部不可读时绝不允许返回空写入计划并报告成功
    return {
      ok: false,
      code: 'settings_unavailable',
      reason: `无法读取 ${RUNNER_LOCAL_NS} 或 ${input.familyId} 宿主设置命名空间，拒绝在零写入下报告成功`,
    }
  }
}

function canonicalizePath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return resolve(target)
  }
}

/** 核实目标 CLI 家族已在宿主执行器注册表中处于注册状态，并校验实时探测到的生效路径与版本兼容性。 */
export function createExecutorRegistrationVerifier(
  executors: ExecutorService,
  runtimes?: RuntimeService,
): (familyId: string, expected?: { readonly expectedPath?: string }) => Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string }> {
  return async (familyId, expected) => {
    const listings = await executors.list().catch(() => [])
    const matched = listings.filter(l => cliFamilyOfExecutor(l.descriptor.id) === familyId)
    if (matched.length === 0) {
      return { ok: false, code: 'plugin_missing', reason: `宿主执行器注册表中未找到 ${familyId} 插件，请先在插件管理中启用对应执行器插件` }
    }
    if (runtimes === undefined) {
      if (expected?.expectedPath !== undefined) {
        return { ok: false, code: 'probe_unavailable', reason: `运行时探测服务未就绪，无法核实 ${familyId} 手选路径已生效` }
      }
      return { ok: true }
    }
    let info: Awaited<ReturnType<RuntimeService['local']>> | undefined
    try {
      info = await runtimes.local({ force: true, executorIds: matched.map(m => m.descriptor.id) })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { ok: false, code: 'probe_failed', reason: `运行时探测失败（${msg}），无法证实新配置已生效，已回滚设置` }
    }
    const adapters = info?.adapters.filter(a => cliFamilyOfExecutor(a.executorId) === familyId) ?? []
    if (adapters.length === 0) {
      return { ok: false, code: 'probe_failed', reason: `运行时探测未返回 ${familyId} 执行器状态，拒绝提交并已回滚设置` }
    }
    let verifiedPathCount = 0
    for (const adapter of adapters) {
      if (adapter.versionWarning !== undefined && adapter.versionWarning.trim().length > 0) {
        return { ok: false, code: 'incompatible_version', reason: `运行时探测报告不兼容版本：${adapter.versionWarning}` }
      }
      if (adapter.state === 'offline' && adapter.reason !== undefined && /不支持的.*版本|不兼容.*版本|低于.*下限|incompatible_version/iu.test(adapter.reason)) {
        return { ok: false, code: 'incompatible_version', reason: `运行时探测报告不兼容版本：${adapter.reason}` }
      }
      if (expected?.expectedPath !== undefined && adapter.cliPath !== undefined && adapter.cliPath.trim().length > 0) {
        if (canonicalizePath(adapter.cliPath) !== canonicalizePath(expected.expectedPath)) {
          return {
            ok: false,
            code: 'effective_path_mismatch',
            reason: `运行时实际生效路径（${adapter.cliPath}）与提交路径（${expected.expectedPath}）不一致，已回滚设置`,
          }
        }
        verifiedPathCount += 1
      }
    }
    if (expected?.expectedPath !== undefined && verifiedPathCount === 0) {
      return {
        ok: false,
        code: 'effective_path_unverified',
        reason: `运行时探测未返回 ${familyId} 的有效 cliPath 证据，无法证实手选路径生效，已回滚设置`,
      }
    }
    return { ok: true }
  }
}
