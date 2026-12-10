/**
 * F013 T024（`FR-010`、`FR-012`；design §2 / §6「去启用 / 去配置」「插件详情配置页」；文档检视 F013-DOC-017）—— Orkest 的 bundle 与行。
 *
 * - `ORKEST_BUNDLES`：各 bundle 的包名（与各包 `package.json` 的 name、`bundle/optional-bundles.json` 一致由测试锁定）；
 * - `PLUGIN_ROWS`：插件面板行详情里由 core-ui 登记配置页的行（`plugins.row.config` 键 `<包名>#<行 id>`）；通知行由 notify 自己登记；
 * - `openPluginBundleOf`：打开插件面板里某个 bundle——经可选的 `pluginNavigation.openBundle`；它不在时退回 `selectPanel('plugins')`；
 *   两者都不行返回 false（调用方写「没有找到 dsh 插件面板」）。能打开时先调 `beforeOpen`（设置页里是 `close()`）。
 * @module @qiaozhi/orkest-core-ui/client/plugin-bundles
 */
import { AGY_FAMILY_ID, isAgyFamily, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'

export const ORKEST_BUNDLES = {
  core: '@qiaozhi/orkest-core',
  codex: '@qiaozhi/orkest-executor-codex',
  claudeCode: '@qiaozhi/orkest-executor-claude-code',
  opencode: '@qiaozhi/orkest-executor-opencode',
  zcode: '@qiaozhi/orkest-executor-zcode',
  agy: '@qiaozhi/orkest-executor-agy',
  artifact: '@qiaozhi/orkest-artifact',
  evidence: '@qiaozhi/orkest-evidence',
  notify: '@qiaozhi/orkest-notify',
} as const

const EXECUTOR_BUNDLES: Readonly<Record<string, string>> = {
  // F041（design §2.4）：dsh 原生成员执行器随 Core 装载，归 Core 的包（不是可选 bundle）。
  'dsh-native': ORKEST_BUNDLES.core,
  codex: ORKEST_BUNDLES.codex,
  'claude-code': ORKEST_BUNDLES.claudeCode,
  opencode: ORKEST_BUNDLES.opencode,
  zcode: ORKEST_BUNDLES.zcode,
  agy: ORKEST_BUNDLES.agy,
}

/**
 * 执行器所在的 bundle；不认识的执行器（替身、第三方）为 `undefined`——调用方打开插件列表，不再退回执行器共享层的包
 * （F041 起它并入 Core，不再是可选 bundle）。
 */
export function executorBundleOf(executorId: string): string | undefined {
  if (isPrivateCodexExecutor(executorId)) return ORKEST_BUNDLES.codex
  // F050：agy 各账号（agy-<id>）同属 agy 插件
  return EXECUTOR_BUNDLES[isAgyFamily(executorId) ? AGY_FAMILY_ID : executorId]
}

export type RowKind = 'core' | 'core-service' | 'executor'

/** core-ui 登记配置页的行（`ns` = 行 id = 设置命名空间）。 */
export const PLUGIN_ROWS: readonly { readonly bundle: string; readonly rowId: string; readonly kind: RowKind }[] = [
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-core-storage', kind: 'core' },
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-core-service', kind: 'core-service' },
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-core-ui', kind: 'core' },
  // F041：执行器共享层的两行并入 Core 的包；配置页照旧按执行器类（字段在设置「执行器」页）。
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-runner-local', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-executor-shared', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.core, rowId: 'orkest-executor-dsh-native', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.codex, rowId: 'orkest-executor-codex', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.claudeCode, rowId: 'orkest-executor-claude-code', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.opencode, rowId: 'orkest-executor-opencode', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.zcode, rowId: 'orkest-executor-zcode', kind: 'executor' },
  { bundle: ORKEST_BUNDLES.agy, rowId: 'orkest-executor-agy', kind: 'executor' },
]

export const rowConfigKey = (bundle: string, rowId: string): string => `${bundle}#${rowId}`

export const PLUGIN_NAV_COPY = {
  missing: '没有找到 dsh 插件面板',
} as const

export interface PluginNavigationLike {
  openBundle(packageName: string): void
}

export function openPluginBundleOf(deps: { readonly navigation: () => PluginNavigationLike | undefined; readonly selectPanel: (key: string) => void }): (packageName: string, beforeOpen?: () => void) => boolean {
  return (packageName, beforeOpen) => {
    const nav = deps.navigation()
    if (nav !== undefined) {
      beforeOpen?.()
      nav.openBundle(packageName)
      return true
    }
    // F013-CODE-004：先选面板、成功了再关设置弹窗——面板不在时 selectPanel 抛错，弹窗还开着，「没有找到」才写得出来。
    try { deps.selectPanel('plugins') } catch { return false }
    beforeOpen?.()
    return true
  }
}

/**
 * 工作面里的「去插件面板」：给了包且宿主能按包打开就直达；否则退回打开插件面板。打不开返回 false。
 * @param host - 工作面宿主（`openPluginBundle` 由客户端入口经 `openPluginBundleOf` 装上）。
 */
export function openPluginsOf(host: { openPluginBundle?(packageName: string): boolean; selectPanel(key: string): void } | undefined, packageName: string | undefined): boolean {
  if (packageName !== undefined && host?.openPluginBundle !== undefined) return host.openPluginBundle(packageName)
  try { host?.selectPanel('plugins'); return host !== undefined } catch { return false }
}
