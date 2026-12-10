/**
 * F014（design §2「tab 三态在浏览器侧合成」）——已知执行器插件目录。
 *
 * `ExecutorService.list()` 只返回**已加载**的执行器；停用 / 加载失败的执行器插件只出现在 dsh 的插件清单里。运行时工作面用本目录
 * 把插件清单的条目（按 `moduleName`）映射回执行器，合成 tab 三态。不在目录里但已加载的执行器照常有 tab（按启用处理）。
 * 只追加、不改名。
 */

export interface KnownExecutorPlugin {
  readonly executorId: string
  /** 插件包名：在插件清单条目里按模块名精确匹配。 */
  readonly moduleName: string
  readonly displayName: string
  /** F041（design §2.4）：随 Core bundle 装载（不是可选插件）——运行时 tab 并进「dsh 原生」，不出「未安装」一态。 */
  readonly coreBuiltin?: true
}

export const EXECUTOR_PLUGIN_CATALOG: readonly KnownExecutorPlugin[] = [
  { executorId: 'codex', moduleName: '@qiaozhi/orkest-executor-codex', displayName: 'Codex' },
  { executorId: 'claude-code', moduleName: '@qiaozhi/orkest-executor-claude-code', displayName: 'Claude Code' },
  { executorId: 'opencode', moduleName: '@qiaozhi/orkest-executor-opencode', displayName: 'OpenCode' },
  { executorId: 'zcode', moduleName: '@qiaozhi/orkest-executor-zcode', displayName: 'zcode' },
  { executorId: 'agy', moduleName: '@qiaozhi/orkest-executor-agy', displayName: 'agy' },
  { executorId: 'dsh-native', moduleName: '@qiaozhi/orkest-executor-dsh-native', displayName: 'dsh', coreBuiltin: true },
]

/**
 * 按插件包名查目录项。
 * @param moduleName - 插件清单条目的模块名。
 * @returns 目录项；不是已知执行器插件时为 `undefined`。
 */
export function executorPluginOf(moduleName: string): KnownExecutorPlugin | undefined {
  return EXECUTOR_PLUGIN_CATALOG.find(e => e.moduleName === moduleName)
}
