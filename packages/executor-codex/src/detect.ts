/**
 * CLI 探测的**显式路径**分支（FR-009 / NFR-005）。
 *
 * 「怎么解析 codex 的版本输出」归 `runner-local` 的 `detectCli`（解析函数在库包 `cli-detection`）；本文件只补它公开面盖不住的那一格——
 * `CliSpec` 没有 path 字段，`runner.detect()` 的候选顺序是「runner 配置的 cliPaths →
 * `CODEX_BIN` → PATH」，因此本适配器自己的 `cliPath` 只能在这里实现：**显式路径优先**，
 * 且失败**不静默回退**到别处（静默回退会让用户以为配的那个 CLI 在跑）。
 */

import { dirname } from 'node:path'

import { executorFailure, type FailureInput } from '@qiaozhi/orkest-contracts'
import {
  formatVersion,
  parseVersion,
  VERSION_PROBE_TIMEOUT_MS,
  versionWarningFor,
  type CliDetection,
  type CliSpec,
} from '@qiaozhi/orkest-cli-detection'
import type { LocalRunner, RunResult } from '@qiaozhi/orkest-runner-local'

/** 失败分类拼进可读原因：`missing_binary：…`（与 runner-local 同口径）。 */
function reasonOf(input: FailureInput): string {
  const failure = executorFailure(input)
  return `${failure.class}：${failure.message}`
}

function offline(spec: CliSpec, observedAt: number, reason: string): CliDetection {
  return { executorId: spec.executorId, state: 'offline', reason, observedAt }
}

/**
 * 探测 codex CLI。
 * @param runner - 本机运行时（进程一律经它）。
 * @param spec - 探测规格（executorId / binEnv / binNames / versionArgs / verifiedRange）。
 * @param cliPath - 适配器配置的显式路径；给出时优先于环境变量与 PATH。
 */
export async function detectCodex(
  runner: LocalRunner,
  spec: CliSpec,
  cliPath?: string,
): Promise<CliDetection> {
  if (cliPath === undefined) return runner.detect(spec)
  const observedAt = Date.now()
  let result: RunResult
  try {
    result = await runner.run({
      argv: [cliPath, ...(spec.versionArgs ?? ['--version'])],
      cwd: dirname(cliPath),
      timeoutMs: VERSION_PROBE_TIMEOUT_MS,
    })
  } catch (error) {
    // 未分类异常落 protocol 并保留原始文本（TR-003）；不猜成 missing_binary。
    return offline(
      spec,
      observedAt,
      reasonOf({ class: 'protocol', message: `${spec.executorId} 的显式路径无法执行：${cliPath}`, detail: error }),
    )
  }
  if (result.timedOut) {
    return offline(
      spec,
      observedAt,
      reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本探测超时（${VERSION_PROBE_TIMEOUT_MS}ms）：${cliPath}` }),
    )
  }
  if (result.code !== 0) {
    return offline(
      spec,
      observedAt,
      reasonOf({
        class: 'missing_binary',
        message: `${spec.executorId} 的显式路径不可用（退出码 ${String(result.code)}）：${cliPath}${result.stderr.trim().length > 0 ? `；stderr：${result.stderr.trim()}` : ''}`,
      }),
    )
  }
  const firstLine = result.lines.find(line => line.trim().length > 0)
  if (firstLine === undefined) {
    return offline(
      spec,
      observedAt,
      reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本探测没有任何输出：${cliPath}` }),
    )
  }
  const parsed = parseVersion(firstLine)
  if (parsed === undefined) {
    return offline(
      spec,
      observedAt,
      reasonOf({ class: 'protocol', message: `${spec.executorId} 的版本输出无法解析：${JSON.stringify(firstLine)}` }),
    )
  }
  const version = formatVersion(parsed)
  const versionWarning = spec.verifiedRange === undefined ? undefined : versionWarningFor(version, spec.verifiedRange, spec.executorId)
  return {
    executorId: spec.executorId,
    state: 'online',
    path: cliPath,
    version,
    ...(versionWarning === undefined ? {} : { versionWarning }),
    observedAt,
  }
}
