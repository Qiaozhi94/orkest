/**
 * F013 T003（`FR-009`，文档检视 F013-DOC-005 / 021）—— 测试入口的 profile bundle 清单。
 *
 * 可选插件包声明了 `dsh.bundle` 之后，`dsh plugin add` 在**全新** profile 上会把它们自动加成 bundle 层（已链接过的不会，
 * T001 ②）。测试入口按用例用 `--patch` 插行、按需不挂某插件来造「未安装」态；自动加上的 bundle 会与 `--patch` 重复插行，
 * 让这些用例的前提静默失效。所以入口在 `plugin add` 之后一律把 bundles 归一：base → web-app → Core，**缺省剔除全部可选
 * Orkest bundle**；只有显式要求的（F013 自己的旅程：写设置、插件面板按包列出都要求 bundle 层）才装回，排在 Core 之后。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export interface OptionalBundle {
  readonly package: string
  readonly dir: string
  readonly rows: readonly { readonly id: string; readonly name: string }[]
}

/** 可选 Orkest bundle 清单（唯一数据源 `bundle/optional-bundles.json`）。 */
export const OPTIONAL_BUNDLES: readonly OptionalBundle[] = (JSON.parse(readFileSync(resolve(REPO, 'bundle/optional-bundles.json'), 'utf8')) as { bundles: OptionalBundle[] }).bundles

export const BASE_BUNDLE = '@deepseek-ai/dsh-base'
export const WEB_APP_BUNDLE = '@deepseek-ai/dsh-web-app'
export const CORE_BUNDLE_NAME = '@qiaozhi/orkest-core'

const optionalNames = new Set(OPTIONAL_BUNDLES.map(b => b.package))

/**
 * F041（design §2.4）：并入 Core 的旧可选 bundle（执行器共享层）。它的行由 Core 带入，清单里再留它就会重复插行——归一时一律剔除，
 * 不能要求装回。
 */
export const MERGED_INTO_CORE: readonly string[] = ['@qiaozhi/orkest-executor-shared']
const merged = new Set(MERGED_INTO_CORE)

/**
 * 归一后的 bundles：保留非 Orkest 的既有项（dsh-base 等），web-app 与 Core 排在最后两位之前的固定顺序，
 * 可选 Orkest bundle 只留 `keep` 里的（按清单顺序，排在 Core 之后）。
 */
export function normalizedBundles(current: readonly string[] | undefined, keep: readonly string[] = []): string[] {
  for (const name of keep) if (!optionalNames.has(name)) throw new Error(`不是可选 Orkest bundle：${name}`)
  const others = (current ?? [BASE_BUNDLE]).filter(b => b !== WEB_APP_BUNDLE && b !== CORE_BUNDLE_NAME && !optionalNames.has(b) && !merged.has(b))
  const kept = OPTIONAL_BUNDLES.map(b => b.package).filter(name => keep.includes(name))
  return [...others, WEB_APP_BUNDLE, CORE_BUNDLE_NAME, ...kept]
}

/** 改写 profile 的 `package.json`：bundles 归一（见 {@link normalizedBundles}）；返回写入后的清单。 */
export function normalizeProfileBundles(manifestPath: string, keep: readonly string[] = []): string[] {
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { profile?: { bundles?: string[] } } }
  const bundles = normalizedBundles(pkg.dsh?.profile?.bundles, keep)
  if (JSON.stringify(bundles) !== JSON.stringify(pkg.dsh?.profile?.bundles)) {
    pkg.dsh = { ...pkg.dsh, profile: { ...pkg.dsh?.profile, bundles } }
    writeFileSync(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`)
  }
  const unexpected = bundles.filter(b => optionalNames.has(b) && !keep.includes(b))
  if (unexpected.length > 0) throw new Error(`未要求的可选 bundle 仍在清单里：${unexpected.join(', ')}`)
  return bundles
}

/** 这些 bundle 自带的行 id：以 bundle 层装回时，`--patch` 不得再插同一行。 */
export function rowsOfBundles(names: readonly string[]): ReadonlySet<string> {
  return new Set(OPTIONAL_BUNDLES.filter(b => names.includes(b.package)).flatMap(b => b.rows.map(r => r.id)))
}
