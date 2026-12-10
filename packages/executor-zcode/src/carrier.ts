/**
 * 载体解析（F008 FR-001 / design §2 `carrier.ts`）。
 *
 * 载体是 `zcode-app-cli` 的 npm shim（realpath 落在 `zcode-app-cli/bin/zcode.js`）加子命令 `app-server`。
 * 本机 `PATH` 上靠前的 `zcode` 往往是用户自己的分发脚本或桌面启动器：裸调会走桌面应用、打日志、注册协议处理器，
 * 行为不受 Orkest 控制。因此按 `PATH` 顺序**逐项**查名为 `zcode` 的文件、取 realpath，第一个是 shim 的即为载体；
 * 其余跳过并记入诊断，不回退到「经分发脚本的 `zcode cli app-server`」。
 *
 * 解析在进程内完成，**不 exec 任何命令**（spike 的 `execFileSync('which')` 不进包，静默失效第 1 条）；
 * 版本读取（`--version`）交给 runner（底层 `ctx.subprocess`）。插件配置的路径覆盖同样要过 realpath 校验。
 */

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/** shim 的 realpath 后缀（`<prefix>/lib/node_modules/zcode-app-cli/bin/zcode.js`）。 */
export const SHIM_SUFFIX = join('zcode-app-cli', 'bin', 'zcode.js')

/** app-server 子命令。 */
export const APP_SERVER_ARGS = ['app-server'] as const

/** 文件系统探针（测试注入；缺省读真实文件系统）。 */
export interface CarrierFs {
  /** 是否为可执行的普通文件（跟随符号链接）。 */
  isExecutable(path: string): boolean
  /** realpath；不存在或读不到时抛。 */
  realpath(path: string): string
}

export const NODE_FS: CarrierFs = {
  isExecutable(path) {
    try {
      if (!statSync(path).isFile()) return false
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  },
  realpath: path => realpathSync(path),
}

/** 一条被跳过的候选（进诊断）。 */
export interface SkippedCarrier {
  readonly path: string
  readonly realpath?: string
  readonly reason: string
}

export type CarrierResolution =
  | { readonly ok: true; readonly shim: string; readonly realpath: string; readonly skipped: readonly SkippedCarrier[] }
  | { readonly ok: false; readonly reason: string; readonly skipped: readonly SkippedCarrier[] }

/** realpath 是不是 zcode-app-cli 的 shim。 */
export function isShimRealpath(real: string): boolean {
  return real.endsWith(`/${SHIM_SUFFIX}`) || real.endsWith(`\\${SHIM_SUFFIX}`)
}

/**
 * 解析载体。
 * @param input.binary - 插件配置的路径覆盖（仍须过 realpath 校验，不是 shim 即失败，不再查 `PATH`）。
 * @param input.pathEnv - `PATH` 的值（缺省 `process.env.PATH`）。
 * @param fs - 文件系统探针（测试注入）。
 */
export function resolveCarrier(input: { readonly binary?: string; readonly pathEnv?: string } = {}, fs: CarrierFs = NODE_FS): CarrierResolution {
  const skipped: SkippedCarrier[] = []
  if (input.binary !== undefined && input.binary.length > 0) {
    const verdict = inspect(input.binary, fs)
    if (verdict.ok) return { ok: true, shim: input.binary, realpath: verdict.realpath, skipped }
    skipped.push(verdict.skipped)
    return { ok: false, reason: `配置的 zcode 路径不是 zcode-app-cli：${describe(verdict.skipped)}`, skipped }
  }
  const dirs = (input.pathEnv ?? process.env['PATH'] ?? '').split(delimiter).filter(dir => dir.length > 0)
  const seen = new Set<string>()
  for (const dir of dirs) {
    const candidate = join(dir, 'zcode')
    if (seen.has(candidate)) continue
    seen.add(candidate)
    if (!fs.isExecutable(candidate)) continue
    const verdict = inspect(candidate, fs)
    if (verdict.ok) return { ok: true, shim: candidate, realpath: verdict.realpath, skipped }
    skipped.push(verdict.skipped)
  }
  const reason = skipped.length === 0
    ? '未找到 zcode-app-cli（PATH 上没有名为 zcode 的可执行文件）'
    : `未找到 zcode-app-cli（PATH 上的 zcode 不是 zcode-app-cli：${skipped.map(describe).join('；')}）`
  return { ok: false, reason, skipped }
}

function inspect(path: string, fs: CarrierFs): { ok: true; realpath: string } | { ok: false; skipped: SkippedCarrier } {
  let real: string
  try {
    real = fs.realpath(path)
  } catch (error) {
    return { ok: false, skipped: { path, reason: `读不到 realpath（${error instanceof Error ? error.message : String(error)}）` } }
  }
  if (isShimRealpath(real)) return { ok: true, realpath: real }
  return { ok: false, skipped: { path, realpath: real, reason: '不是 zcode-app-cli 的 shim（用户分发脚本或桌面启动器）' } }
}

function describe(entry: SkippedCarrier): string {
  return entry.realpath === undefined || entry.realpath === entry.path ? `${entry.path}（${entry.reason}）` : `${entry.path} → ${entry.realpath}（${entry.reason}）`
}
