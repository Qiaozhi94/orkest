/**
 * dsh 入口与版本（F041 design §2.2 / §4 `runtimeInfo`、NFR-005）。
 *
 * 成员进程用宿主同一份 dsh 安装：`process.execPath`（宿主的 node）+ dsh CLI 的 `bin.js`。入口按序取：插件配置 `dshBin`
 * → 环境 `DSH_BIN`（与日用启动器 `tools/dogfood/orkest.sh` 同名）→ 宿主自己的入口（`process.argv[1]`，宿主就是 dsh 时）。
 * 取到的路径必须属于 `@deepseek-ai/dsh` 包（就近 `package.json` 的 name），否则不认——不拿别的 node 脚本当 dsh。
 * 版本由 `<bin> --version` 读出（经 runner，底层 `ctx.subprocess`），已验证的版本见 {@link VERIFIED_DSH_VERSIONS}；超出只告警（隔离核验另按版本兜底，T015）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** dsh CLI 的包名。 */
export const DSH_CLI_PACKAGE = '@deepseek-ai/dsh'
/** 环境变量覆盖（与日用启动器同名）。 */
export const DSH_BIN_ENV = 'DSH_BIN'
/** 已验证的 dsh 版本（等于根 `orkest.dsh.version` 的钉住版本，F052 起 `0.2.2-rc.5`；与 `expected-rows.json` 的版本键一致）。 */
export const VERIFIED_DSH_VERSIONS: readonly string[] = Object.freeze(['0.2.2-rc.5'])
/** `--version` 的时限。 */
export const VERSION_TIMEOUT_MS = 15_000

/** 入口定位的输入（测试注入；缺省取本进程）。 */
export interface EntryInputs {
  readonly configured?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 宿主入口（缺省 `process.argv[1]`）。 */
  readonly hostEntry?: string | undefined
  /** 宿主 node（缺省 `process.execPath`）。 */
  readonly node?: string
}

/** 找到的入口。 */
export interface DshEntry {
  readonly node: string
  readonly bin: string
  /** 取自哪里（诊断用）。 */
  readonly source: 'config' | 'env' | 'host'
}

/** 就近 `package.json` 的 name 是否为 dsh CLI。 */
export function isDshCli(bin: string): boolean {
  let dir = dirname(resolve(bin))
  for (let i = 0; i < 6; i += 1) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try {
        return (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }).name === DSH_CLI_PACKAGE
      } catch {
        return false
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
  return false
}

/**
 * 定位 dsh 入口；找不到给出可执行的原因。
 * @param inputs - 配置 / 环境 / 宿主入口。
 */
export function locateDsh(inputs: EntryInputs = {}): { readonly ok: true; readonly entry: DshEntry } | { readonly ok: false; readonly reason: string } {
  const node = inputs.node ?? process.execPath
  const env = inputs.env ?? process.env
  const candidates: [DshEntry['source'], string | undefined][] = [['config', inputs.configured], ['env', env[DSH_BIN_ENV]], ['host', 'hostEntry' in inputs ? inputs.hostEntry : process.argv[1]]]
  const rejected: string[] = []
  for (const [source, path] of candidates) {
    if (path === undefined || path.trim() === '') continue
    if (!existsSync(path)) { rejected.push(`${path}（不存在）`); continue }
    if (!isDshCli(path)) { rejected.push(`${path}（不属于 ${DSH_CLI_PACKAGE}）`); continue }
    return { ok: true, entry: { node, bin: resolve(path), source } }
  }
  const tried = rejected.length === 0 ? '' : `；试过：${rejected.join('、')}`
  return { ok: false, reason: `找不到 dsh 入口：在插件设置里填 dsh CLI 的 bin.js 路径（dshBin），或设环境变量 ${DSH_BIN_ENV}${tried}` }
}

/** `--version` 输出里的版本号（第一行里第一个形如 x.y.z[-pre] 的片段）。 */
export function parseDshVersion(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    const hit = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u.exec(line)
    if (hit !== null) return hit[1]
  }
  return undefined
}

/** 版本判定：读不出 → 不可用；不在已验证清单 → 告警（照常可用）。 */
export function judgeDshVersion(version: string | undefined): { readonly ok: true; readonly warning?: string } | { readonly ok: false; readonly reason: string } {
  if (version === undefined) return { ok: false, reason: 'incompatible_version：读不出 dsh 版本（`--version` 没有给出版本号）' }
  if (VERIFIED_DSH_VERSIONS.includes(version)) return { ok: true }
  return { ok: true, warning: `incompatible_version：dsh 版本 ${version} 超出已验证范围（${VERIFIED_DSH_VERSIONS.join('、')}）；成员按已验证版本的 ACP 口径运行，结论未经本仓验证` }
}

/**
 * 宿主 dsh 安装的 CLI 入口：`profileContext.installAnchor` 是 dsh CLI 的 `package.json`，入口取它 `bin.dsh` 所指的文件。
 * 读不出返回 undefined（退回 `process.argv[1]`）。
 * @param installAnchor - `profileContext.installAnchor`。
 */
export function hostEntryOf(installAnchor: string | undefined): string | undefined {
  if (installAnchor === undefined || !existsSync(installAnchor)) return undefined
  try {
    const manifest = JSON.parse(readFileSync(installAnchor, 'utf8')) as { name?: unknown; bin?: unknown }
    if (manifest.name !== DSH_CLI_PACKAGE) return undefined
    const bin = typeof manifest.bin === 'string' ? manifest.bin : (manifest.bin as { dsh?: unknown } | undefined)?.dsh
    return typeof bin === 'string' ? resolve(dirname(installAnchor), bin) : undefined
  } catch {
    return undefined
  }
}
