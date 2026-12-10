/** 执行器显示名（F002 描述里没有显示名；未知执行器退回 id，不美化）。自 `wiring.ts` 移出（F052：严格档入口闸的拒绝文案也用它）。 */
const DISPLAY_NAMES: Readonly<Record<string, string>> = { codex: 'Codex', 'claude-code': 'Claude Code', opencode: 'OpenCode', zcode: 'zcode', 'dsh-native': 'dsh' }
/** 执行器显示名（派工菜单组标题与组合名首段；F041：原生成员组合显示「dsh 原生 · <provider> · <模型>」）。 */
export const executorDisplayNameOf = (id: string): string => DISPLAY_NAMES[id] ?? id
