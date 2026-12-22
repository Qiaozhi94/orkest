/**
 * F055（FR-003 / AC-003 / §5「接入与改路径」）：
 * 严格路径核验器（自动发现 + 手选绝对路径 + 文件身份 `dev:ino:size:mtime` + 覆盖优先级冲突检测）。
 * 严守静默失效清单 #1：零 `child_process` 导入，版本探测仅经可选注入的 `runProbe`（生产接 `ctx.subprocess`）。
 */

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

import type { PathVerificationInput, PathVerificationResult } from '@qiaozhi/orkest-contracts'
import type { PathVerifierPort } from './cli-attach-flow.ts'

export interface PathProbeOutcome {
  readonly exitCode: number | null
  readonly timedOut?: boolean
  readonly stdout: string
  readonly stderr: string
}

export interface LocalPathVerifierDeps {
  /** 可选版本探测执行器（生产经 `ctx.subprocess`，测试可注入替身）。 */
  readonly runProbe?: (argv: readonly string[], timeoutMs: number) => Promise<PathProbeOutcome>
  /** 若更高优先级配置已显式锁定路径（如 `executor-codex.cliPath`），返回该路径与来源名用于冲突报错。 */
  readonly overridePathFor?: (familyId: string) => { readonly source: string; readonly path: string } | undefined
  /** 当前环境变量（默认 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

const FAMILY_BIN_NAMES: Readonly<Record<string, readonly string[]>> = {
  codex: ['codex'],
  'claude-code': ['claude'],
  agy: ['agy'],
  opencode: ['opencode'],
  zcode: ['zcode'],
}

const PROBE_TIMEOUT_MS = 4_000

function statIdentity(targetPath: string): { readonly canonicalPath: string; readonly fileIdentity: string } | { readonly code: PathVerificationResult['code']; readonly reason: string } {
  let st
  try {
    st = statSync(targetPath)
  } catch {
    return { code: 'not_found', reason: `执行主机上不存在该文件：${targetPath}` }
  }
  if (!st.isFile()) {
    return { code: 'not_executable', reason: `目标路径不是普通可执行文件：${targetPath}` }
  }
  try {
    accessSync(targetPath, constants.X_OK)
  } catch {
    return { code: 'not_executable', reason: `目标文件缺少可执行权限（X_OK）：${targetPath}` }
  }
  let canonicalPath = targetPath
  try { canonicalPath = realpathSync(targetPath) } catch { /* 保留原路径 */ }
  const fileIdentity = `${st.dev}:${st.ino}:${st.size}:${Math.trunc(st.mtimeMs)}`
  return { canonicalPath, fileIdentity }
}

function findOnPath(names: readonly string[], env: Readonly<Record<string, string | undefined>>): string | undefined {
  const pathEnv = env['PATH'] ?? ''
  const dirs = pathEnv.split(delimiter).filter(Boolean)
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = join(dir, name)
      const check = statIdentity(candidate)
      if ('canonicalPath' in check) return candidate
    }
  }
  return undefined
}

function parseSemver(text: string): string | undefined {
  const m = /(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/u.exec(text)
  return m?.[1]
}

export function createLocalPathVerifier(deps: LocalPathVerifierDeps = {}): PathVerifierPort {
  const env = deps.env ?? process.env
  return {
    async verify(input: PathVerificationInput): Promise<Omit<PathVerificationResult, 'token' | 'verifiedAt'>> {
      if (input.familyId === 'dsh-native') {
        return { ok: false, mode: input.mode, familyId: input.familyId, code: 'unsupported', reason: 'DeepSeek Harness 属于宿主内建运行时，不支持自定义路径接入' }
      }

      let resolvedPath: string | undefined
      if (input.mode === 'manual') {
        const raw = input.path?.trim() ?? ''
        if (raw.length === 0) {
          return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_found', reason: '请填写执行主机上的可执行文件绝对路径' }
        }
        if (!isAbsolute(raw)) {
          return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_found', reason: `手选路径必须是绝对路径：${raw}` }
        }
        // 严格手选：只核验用户指定文件，绝不静默回退到 PATH
        resolvedPath = raw
      } else {
        const names = FAMILY_BIN_NAMES[input.familyId]
        if (names === undefined) {
          return { ok: false, mode: input.mode, familyId: input.familyId, code: 'unsupported', reason: `不支持自动发现该 CLI 类型：${input.familyId}` }
        }
        resolvedPath = findOnPath(names, env)
        if (resolvedPath === undefined) {
          return {
            ok: false,
            mode: input.mode,
            familyId: input.familyId,
            code: 'not_found',
            reason: `当前执行主机 PATH 中未检测到 ${input.familyId} 可执行文件，请按官方指引安装后点击复查，或切换到「手选绝对路径」指定文件`,
          }
        }
      }

      const idCheck = statIdentity(resolvedPath)
      if (!('canonicalPath' in idCheck)) {
        return { ok: false, mode: input.mode, familyId: input.familyId, code: idCheck.code, reason: idCheck.reason }
      }

      // 优先级覆盖冲突检测（如 executor-codex.cliPath 覆盖了 runner.cliPaths）
      const override = deps.overridePathFor?.(input.familyId)
      if (override !== undefined && override.path.trim().length > 0) {
        let overrideCanonical = override.path
        try { overrideCanonical = realpathSync(override.path) } catch { /* 使用原值比较 */ }
        if (overrideCanonical !== idCheck.canonicalPath) {
          return {
            ok: false,
            mode: input.mode,
            familyId: input.familyId,
            code: 'priority_conflict',
            resolvedPath,
            canonicalPath: idCheck.canonicalPath,
            fileIdentity: idCheck.fileIdentity,
            reason: `更高优先级的配置 ${override.source}（${override.path}）会覆盖当前选择路径，请先清理冲突配置或直接选择该路径`,
          }
        }
      }

      let version: string | undefined
      if (deps.runProbe !== undefined) {
        try {
          const probe = await deps.runProbe([resolvedPath, '--version'], PROBE_TIMEOUT_MS)
          if (probe.timedOut) {
            return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_executable', resolvedPath, canonicalPath: idCheck.canonicalPath, fileIdentity: idCheck.fileIdentity, reason: `版本探测超时（${PROBE_TIMEOUT_MS}ms）：${resolvedPath}` }
          }
          if (probe.exitCode !== 0) {
            return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_executable', resolvedPath, canonicalPath: idCheck.canonicalPath, fileIdentity: idCheck.fileIdentity, reason: `可执行文件探测失败（退出码 ${String(probe.exitCode)}）：${probe.stderr.trim() || resolvedPath}` }
          }
          version = parseSemver(`${probe.stdout}\n${probe.stderr}`)
        } catch (err) {
          return { ok: false, mode: input.mode, familyId: input.familyId, code: 'not_executable', resolvedPath, canonicalPath: idCheck.canonicalPath, fileIdentity: idCheck.fileIdentity, reason: `无法执行版本探测：${err instanceof Error ? err.message : String(err)}` }
        }
      }

      return {
        ok: true,
        mode: input.mode,
        familyId: input.familyId,
        resolvedPath,
        canonicalPath: idCheck.canonicalPath,
        fileIdentity: idCheck.fileIdentity,
        ...(version === undefined ? {} : { version }),
      }
    },
  }
}
