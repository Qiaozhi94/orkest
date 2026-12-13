/** CI 的快照只在真实冒烟组生效。替身和普通浏览器 E2E 不受日用插件状态影响。 */
export function smokeCliSkip(executor: string): string | undefined {
  if (process.env.ORKEST_SMOKE !== '1') return undefined
  const disabled = process.env.ORKEST_SMOKE_DISABLED_EXECUTORS?.split(',')
  return disabled?.includes(executor) === true
    ? `${executor} 在日用插件开关中已停用，跳过真实冒烟`
    : undefined
}
