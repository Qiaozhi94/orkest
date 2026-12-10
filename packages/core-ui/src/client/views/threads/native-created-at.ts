/**
 * F038（IR-004 / #39；CODE-019③ / CODE-033）—— 原生会话创建时间的客户端取数：
 * - 候选只来自 `nativeOpenable` 判定通过的原生会话（成员 / 子代理 / 目录里刚出现、清单还没覆盖的都不请求；清单未知时一个都不请求）；
 * - 只请求「还没取到、且近期没试过」的 id，并防抖——目录每次变化、清单每次回包都全量重发会让服务端反复读盘；
 * - 响应按 id 合并进已知表。
 * 纯函数（node 测试不加载 react）；取数 hook 在 `use-native-created-at.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-created-at
 */
import { nativeOpenable } from './native-model.ts'
import type { MemberIds, NativeSessionList } from './native-model.ts'

/** 读不到的 id 再试之前至少隔这么久（会话晚出现是常态，但不该每次目录变化都重试）。 */
export const CREATED_AT_RETRY_MS = 30_000
/** 防抖：目录变化、清单回包后等这么久再发。 */
export const CREATED_AT_DEBOUNCE_MS = 300

/** 可以请求创建时间的原生会话 id：必须通过成员会话判定（清单未知 → 空）。 */
export function nativeCreatedAtCandidates(list: NativeSessionList | undefined, member: MemberIds): readonly string[] {
  if (list === undefined) return []
  return list.ids.filter(id => { const s = list.byId[id]; return s !== undefined && nativeOpenable(id, member, s.origin) })
}

/** 这一轮真正要请求的 id：候选里还没取到、且（没试过或距上次试已过 `retryAfterMs`）的。 */
export function createdAtRequestOf(input: {
  readonly candidates: readonly string[]
  readonly known: Readonly<Record<string, number>>
  /** id → 上次请求的时刻（epoch ms）。 */
  readonly tried: ReadonlyMap<string, number>
  readonly now: number
  readonly retryAfterMs?: number
}): readonly string[] {
  const retry = input.retryAfterMs ?? CREATED_AT_RETRY_MS
  return input.candidates.filter(id => {
    if (input.known[id] !== undefined) return false
    const at = input.tried.get(id)
    return at === undefined || input.now - at >= retry
  })
}

/** 并入响应：只收有值的行，返回新表（无变化返回原对象，避免无谓重渲染）。 */
export function mergeCreatedAt(known: Readonly<Record<string, number>>, rows: readonly { readonly sessionId: string; readonly createdAt?: number }[]): Readonly<Record<string, number>> {
  let next: Record<string, number> | undefined
  for (const r of rows) if (r.createdAt !== undefined && known[r.sessionId] !== r.createdAt) (next ??= { ...known })[r.sessionId] = r.createdAt
  return next ?? known
}
