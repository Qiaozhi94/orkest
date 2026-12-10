/**
 * F038（NFR-004；CODE-020）—— 会话面的本机记忆（分类、各分类选中项、归档视图开关）：读写失败按默认，不影响功能。
 * 从 `threads-surface.tsx` 抽出（纯函数，node 测试不加载 react）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/remembered
 */

export type ThreadsCategory = 'solo' | 'task'

/**
 * v2 键：旧 `orkest:threads` 的 `archived` 是「把归档项加回列表」的过滤语义，v2 是「只看归档」的视图开关；
 * 换键让升级用户落在默认正常视图，而不是被旧的 `archived: true` 带进归档视图（F038-CODE-020）。
 */
export const THREADS_STORAGE_KEY = 'orkest:threads:v2'
/** 旧键：升级后不再读，读 v2 时顺手清掉（一次性，失败忽略）。 */
export const LEGACY_THREADS_STORAGE_KEY = 'orkest:threads'

export interface Remembered { readonly category: ThreadsCategory; readonly selected: Partial<Record<ThreadsCategory, string>>; readonly archived: boolean }

export const DEFAULT_REMEMBERED: Remembered = { category: 'solo', selected: {}, archived: false }

/** 解析本机记忆：坏 JSON / 非对象 / 未知分类 / 非字符串选中项一律按默认（只收合法字段）。 */
export function parseRemembered(raw: string | null | undefined): Remembered {
  if (raw === null || raw === undefined) return DEFAULT_REMEMBERED
  try {
    const v = JSON.parse(raw) as unknown
    if (typeof v !== 'object' || v === null) return DEFAULT_REMEMBERED
    const o = v as { category?: unknown; selected?: unknown; archived?: unknown }
    const category: ThreadsCategory = o.category === 'task' ? 'task' : 'solo'
    const selected: Partial<Record<ThreadsCategory, string>> = {}
    if (typeof o.selected === 'object' && o.selected !== null) {
      const s = o.selected as Record<string, unknown>
      if (typeof s.solo === 'string') selected.solo = s.solo
      if (typeof s.task === 'string') selected.task = s.task
    }
    return { category, selected, archived: o.archived === true }
  } catch { return DEFAULT_REMEMBERED }
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** 读记忆（读 v2 键；顺手清掉旧键）。存储不可用 / 抛错按默认。 */
export function readRemembered(storage: StorageLike | undefined): Remembered {
  try {
    if (storage === undefined) return DEFAULT_REMEMBERED
    const value = parseRemembered(storage.getItem(THREADS_STORAGE_KEY))
    try { storage.removeItem(LEGACY_THREADS_STORAGE_KEY) } catch { /* 清不掉不影响 */ }
    return value
  } catch { return DEFAULT_REMEMBERED }
}

export function writeRemembered(storage: StorageLike | undefined, v: Remembered): void {
  try { storage?.setItem(THREADS_STORAGE_KEY, JSON.stringify(v)) } catch { /* 记不住只影响下次打开 */ }
}
