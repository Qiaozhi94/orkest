/**
 * BUG-20261020002 —— 组合菜单「最近选过的模型」（本浏览器，localStorage）：不过滤时每组前几项按它排。
 * 只是排序便利，读写都包 try/catch——隐私窗口 / 存储被禁 / 内容损坏时读到空表（按目录次序），写失败忽略。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/combo-recent
 */

export const RECENT_KEY = 'orkest.comboPicker.recent.v1'
export const RECENT_MAX = 30

/** 存取面（生产：`window.localStorage`；测试可替换）。 */
export interface RecentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const defaultStorage = (): RecentStorage | undefined => {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** 最近选过的模型 key，越近越前；读不到 / 不是字符串数组 → 空表。 */
export function readRecent(storage: RecentStorage | undefined = defaultStorage()): string[] {
  try {
    const raw = storage?.getItem(RECENT_KEY)
    if (raw === null || raw === undefined) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

/** 记一次选择（移到最前，去重，保留 {@link RECENT_MAX} 条）；写失败忽略。 */
export function recordRecent(modelKey: string, storage: RecentStorage | undefined = defaultStorage()): void {
  try {
    const next = [modelKey, ...readRecent(storage).filter(k => k !== modelKey)].slice(0, RECENT_MAX)
    storage?.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // 只是排序便利：存不下就按目录次序。
  }
}
