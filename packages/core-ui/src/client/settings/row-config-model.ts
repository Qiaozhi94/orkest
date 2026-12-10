/**
 * F013 T024（`FR-010`、`FR-012`）—— 插件面板行详情配置页的文案与摘要。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/settings/row-config-model
 */

export const ROW_CONFIG_COPY = {
  /** FR-012：与 `tools/dogfood/profile-maintenance.mjs` 修复时打印的说明同义。 */
  coreHint: '不要单独停用这一行：只停一行会让竖栏和设置入口消失。要停用 Orkest，请在插件面板里停用整个「Orkest Core」。',
  notRunning: '这个插件没有在运行，启用后可在这里配置',
  noFields: '这一行没有可在这里改的配置',
} as const

const SUMMARIES: Readonly<Record<string, string>> = {
  'orkest-core-storage': 'Orkest 的任务、会话与派工记录的存储',
  'orkest-core-service': 'Orkest Core 服务：任务、会话、派工与协调；编号前缀、默认审批档、协调者默认载体在这里改',
  'orkest-core-ui': 'Orkest 的竖栏、工作面与设置页',
  'orkest-runner-local': '在本机拉起执行器 CLI 的运行时；可为各执行器指定 CLI 路径',
  'orkest-executor-shared': '执行器共享层：探测、成员会话与空闲回收',
  'orkest-executor-dsh-native': 'dsh 成员执行器：以私有 profile 的 dsh ACP 子进程接成员派工；可指定 dsh 入口',
  'orkest-executor-codex': 'Codex 执行器：驱动本机 codex CLI',
  'orkest-executor-claude-code': 'Claude Code 执行器：驱动本机 claude CLI',
  'orkest-executor-opencode': 'OpenCode 执行器：驱动本机 opencode CLI',
  'orkest-executor-zcode': 'zcode 执行器：驱动本机 zcode CLI',
  'orkest-executor-agy': 'agy 执行器：驱动本机 agy（Google Antigravity CLI），成员用 Orkest 专用的私有目录',
}

export function rowSummaryOf(rowId: string): string {
  return SUMMARIES[rowId] ?? rowId
}
