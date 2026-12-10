/**
 * CLI 探测（T006 / FR-009 / AC-008）：路径 → 版本 → 显式告警。
 *
 * design §2 的职责表把「怎么解析某个 CLI 的版本输出」留在这里，把「可执行文件查找」交给 seam：
 * 候选顺序是 **配置路径 → `binEnv` 环境变量 → PATH 候选名**，三者都经 provider 的
 * `resolveExecutable` 解析（这样换 provider 就是换机器，而不是换解析逻辑）。
 *
 * 失败一律结构化：离线必须给出原因，且原因首段是契约里的失败分类词（`missing_binary` /
 * `protocol` / `incompatible_version`），消费方不必解析自然语言。任何未分类异常落 `protocol`
 * 并保留原始文本（TR-003）。
 */
import { accessSync, constants, statSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'

import { executorFailure } from '@qiaozhi/orkest-contracts'
import type { FailureInput } from '@qiaozhi/orkest-contracts'

import { VERSION_PROBE_TIMEOUT_MS, versionWarningFor } from '@qiaozhi/orkest-cli-detection'

import type { CliDetection, CliSpec, RunResult, RunSpec } from './types.ts'

/** 探测依赖：由 runner（或插件服务）注入，避免本模块自己持有进程通道。 */
export interface DetectDeps {
  run(spec: RunSpec): Promise<RunResult>
  /** seam 的可执行文件查找；缺失时只接受绝对路径（并如实说明）。 */
  resolveExecutable?(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
  /** `config.cliPaths`：每个 executorId 的绝对路径，优先级最高。 */
  cliPaths?: Readonly<Record<string, string>>
  now?: () => number
}

interface Candidate {
  readonly source: string
  readonly command: string
}

/** 把失败分类拼进可读原因：`missing_binary：…`。 */
function reasonOf(input: FailureInput): string {
  const failure = executorFailure(input)
  return `${failure.class}：${failure.message}`
}

function candidatesOf(spec: CliSpec, cliPaths?: Readonly<Record<string, string>>): Candidate[] {
  const candidates: Candidate[] = []
  const configured = cliPaths?.[spec.executorId]
  if (configured) candidates.push({ source: 'config.cliPaths', command: configured })
  const fromEnv = process.env[spec.binEnv]
  if (fromEnv) candidates.push({ source: spec.binEnv, command: fromEnv })
  for (const name of spec.binNames) candidates.push({ source: 'PATH', command: name })
  return candidates
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 解析一个候选；返回 canonical 路径或一条可读的失败说明。 */
async function resolveCandidate(
  deps: DetectDeps,
  candidate: Candidate,
): Promise<{ path: string } | { error: string }> {
  const resolver = deps.resolveExecutable
  if (resolver) {
    try {
      return { path: await resolver(candidate.command) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  // 没有 resolveExecutable 的 seam：只认绝对路径，且必须显式说明——不回退到自建 PATH 查找。
  if (!isAbsolute(candidate.command)) {
    return { error: `subprocess seam 未提供 resolveExecutable，无法按 PATH 查找 ${JSON.stringify(candidate.command)}` }
  }
  return isExecutableFile(candidate.command)
    ? { path: candidate.command }
    : { error: `${JSON.stringify(candidate.command)} 不是可执行文件` }
}

/** 离线结论（原因必填）。 */
function offline(spec: CliSpec, observedAt: number, reason: string): CliDetection {
  return { executorId: spec.executorId, state: 'offline', reason, observedAt }
}

/**
 * 探测一个 CLI：解析路径 → 跑 `--version` → 与 `verifiedRange` 比对。
 * @param deps - 进程与查找通道（由 runner 注入）。
 * @param spec - 探测规格（executorId / binEnv / binNames / versionArgs / verifiedRange）。
 */
export async function detectCli(deps: DetectDeps, spec: CliSpec): Promise<CliDetection> {
  const observedAt = (deps.now ?? Date.now)()
  const candidates = candidatesOf(spec, deps.cliPaths)
  if (candidates.length === 0) {
    return offline(spec, observedAt, reasonOf({ class: 'missing_binary', message: `${spec.executorId} 没有任何候选路径` }))
  }

  const attempts: string[] = []
  let resolved: string | undefined
  for (const candidate of candidates) {
    const outcome = await resolveCandidate(deps, candidate)
    if ('path' in outcome) {
      resolved = outcome.path
      break
    }
    attempts.push(`${candidate.source}=${JSON.stringify(candidate.command)}：${outcome.error}`)
  }

  if (resolved === undefined) {
    return offline(
      spec,
      observedAt,
      reasonOf({
        class: 'missing_binary',
        message: `${spec.executorId} 的 CLI 不可用（候选：${candidates.map(c => JSON.stringify(c.command)).join('、')}）；${attempts.join('；')}`,
      }),
    )
  }

  // 版本探测的 cwd 取 CLI 自身所在目录：它对「CLI 所在的那台机器」一定存在，远程 provider 下也成立。
  const cwd = isAbsolute(resolved) ? dirname(resolved) : process.cwd()
  let probed: RunResult
  try {
    probed = await deps.run({
      argv: [resolved, ...(spec.versionArgs ?? ['--version'])],
      cwd,
      timeoutMs: VERSION_PROBE_TIMEOUT_MS,
    })
  } catch (error) {
    return offline(spec, observedAt, reasonOf({ class: 'protocol', message: `${spec.executorId} 版本探测无法完成：${String(error)}`, detail: error }))
  }

  if (probed.timedOut) {
    return offline(spec, observedAt, reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本探测超时（${VERSION_PROBE_TIMEOUT_MS}ms）` }))
  }
  if (probed.code !== 0) {
    return offline(
      spec,
      observedAt,
      reasonOf({
        class: 'protocol',
        message: `${spec.executorId} 的版本探测以退出码 ${String(probed.code)} 结束（stderr：${probed.stderr.trim()}）`,
      }),
    )
  }

  const firstLine = probed.lines.find(line => line.trim().length > 0)
  if (firstLine === undefined) {
    return offline(spec, observedAt, reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本探测没有任何输出` }))
  }

  // 版本号以 semver 三元组为准（`codex-cli 0.154.0` / `v24.20.0` 都取第一个匹配）。
  const match = /(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/u.exec(firstLine)
  if (!match?.[1]) {
    return offline(
      spec,
      observedAt,
      reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本输出无法解析：${JSON.stringify(firstLine)}` }),
    )
  }

  const version = match[1]
  const versionWarning = spec.verifiedRange
    ? versionWarningFor(version, spec.verifiedRange, spec.executorId)
    : undefined

  return {
    executorId: spec.executorId,
    state: 'online',
    path: resolved,
    version,
    ...(versionWarning === undefined ? {} : { versionWarning }),
    observedAt,
  }
}
