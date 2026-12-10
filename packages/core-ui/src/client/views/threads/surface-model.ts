/**
 * F038（会话面）—— 会话面左栏 / 主区的判定收成纯函数，使「按钮点了有没有反应」「说明行显不显示」可被单测锁住：
 * 主区显示哪一块（CODE-003）、成员会话清单说明行（CODE-010）、行控件（CODE-012）。其余判定（恢复计划）随各 finding 追加。
 * 纯函数，不加载 react（node 测试）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/surface-model
 */

import { NATIVE_COPY } from './native-model.ts'
import type { MemberIds } from './native-model.ts'
import type { ThreadArchiveReason, ThreadRailRow } from '../rail/thread-rail-model.ts'

/** 会话面主区的四种内容。 */
export type MainView = 'draft' | 'native' | 'room' | 'pick'

/**
 * 主区显示什么：**新会话草稿优先**于已选中的原生 / Orkest 会话——「＋ 新会话」点了必须有反应，
 * 原生会话并入「独立」后，选中项可能是原生会话，先判它会让新会话页永远出不来（F038-CODE-003）。
 */
export function mainViewOf(input: { readonly draft: boolean; readonly openNative: string | undefined; readonly selectedRoom: unknown }): MainView {
  if (input.draft) return 'draft'
  if (input.openNative !== undefined) return 'native'
  if (input.selectedRoom !== undefined) return 'room'
  return 'pick'
}

/** 「独立」档下原生会话列表旁的说明行：说明原生会话为什么没列（静默失效 #3 / #39：不得无声消失）。 */
export interface NativeNotice {
  /** `missing` = dsh 会话服务缺席；`loading` = 成员会话清单还在读（此时原生会话暂不列）；`unknown` = 读取失败（带原因）。 */
  readonly kind: 'missing' | 'loading' | 'unknown'
  readonly text: string
}

export function nativeNoticeOf(input: { readonly category: 'solo' | 'task'; readonly sessionsPresent: boolean; readonly member: MemberIds }): NativeNotice | undefined {
  if (input.category !== 'solo') return undefined
  if (!input.sessionsPresent) return { kind: 'missing', text: NATIVE_COPY.servicesMissing }
  const { member } = input
  if (member.state === 'ready') return undefined
  return member.reason === undefined
    ? { kind: 'loading', text: NATIVE_COPY.filterLoading }
    : { kind: 'unknown', text: `${NATIVE_COPY.filterUnknown}（${member.reason}）` }
}

/** 一行上要给的控件。 */
export interface RowControls {
  /** `toggle` = 置顶 / 取消置顶；`unavailable` = 该能力缺席（置灰，不隐藏）；`none` = 不给（归档视图的行）。 */
  readonly pin: 'toggle' | 'unavailable' | 'none'
  /** 行内「归档」（只在正常视图：已结束的 Orkest 会话、原生会话）。 */
  readonly archive: boolean
  /** 归档视图里该行的恢复动作（缺省 = 不在归档视图）。 */
  readonly restore?: ThreadArchiveReason
}

/**
 * 一行给哪些控件。**置顶开关与是否已结束无关**：已结束的置顶会话也得能取消置顶（F038-CODE-012）；
 * 归档视图里的行（含原生）只给恢复，不给置顶 / 归档。
 */
export function rowControlsOf(row: ThreadRailRow, caps: { readonly nativePin: boolean }): RowControls {
  if (row.archiveReason !== undefined) return { pin: 'none', archive: false, restore: row.archiveReason }
  if (row.kind === 'native') return { pin: caps.nativePin ? 'toggle' : 'unavailable', archive: true }
  return { pin: 'toggle', archive: row.ended === true }
}

/** 归档视图里「恢复」这一行要做什么（FR-005 的四种原因）。 */
export type RestorePlan =
  | { readonly kind: 'native' }
  | { readonly kind: 'room' }
  /** 所属任务归档：确认后 `restoreTask`，不调 `restoreRoom`。 */
  | { readonly kind: 'task'; readonly taskId: string; readonly confirm: string }
  | { readonly kind: 'error'; readonly message: string }

export const RESTORE_TASK_CONFIRM = '恢复所属任务会恢复整个任务及其会话，继续？'

export function restorePlanOf(row: ThreadRailRow, rooms: readonly { readonly roomId: string; readonly taskId?: string }[]): RestorePlan {
  switch (row.archiveReason) {
    case 'native': return { kind: 'native' }
    case 'room': return { kind: 'room' }
    case 'task':
    case 'both': {
      const taskId = rooms.find(x => x.roomId === row.key)?.taskId
      return taskId === undefined ? { kind: 'error', message: '找不到所属任务' } : { kind: 'task', taskId, confirm: RESTORE_TASK_CONFIRM }
    }
    default: return { kind: 'error', message: '这一行不在归档视图里' }
  }
}

/** 会话面一行的渲染输入（`ThreadRow` 的 props，除动作句柄外全是可比的值）。 */
export interface ThreadRowInput {
  readonly row: ThreadRailRow
  /** 该行是否是右侧正打开的会话。 */
  readonly current: boolean
  /** 该行正在就地改名。 */
  readonly renaming: boolean
  /** 该行的就地错误（恢复失败等）；缺省 = 没有。 */
  readonly error: string | undefined
  /** 排序口径（原生行在「创建时间」排序下尾注「创建时间未知」）。 */
  readonly sort: 'updated' | 'created'
  /** 原生会话置顶能力是否在（决定置顶项是否置灰）。 */
  readonly nativePin: boolean
}

const ROW_FIELDS: readonly (keyof ThreadRailRow)[] = ['key', 'kind', 'title', 'subtitle', 'pinned', 'archived', 'lastActivityAt', 'createdAt', 'stateLabel', 'ended', 'running', 'archiveReason', 'projectId', 'projectTitle']

/**
 * BUG-20261121002：两次渲染之间一行是否不必重画。`threadRailModel` 每次都产出新的行对象，按引用比较等于不 memo——
 * 这里逐字段比行的显示内容与该行自己的界面状态；动作句柄经稳定引用传入，不参与比较。
 * **`ThreadRailRow` 新增字段时须加进 `ROW_FIELDS`**（`thread-row-equal.test.ts` 以类型穷举锁住）。
 */
export function sameThreadRowInput(a: ThreadRowInput, b: ThreadRowInput): boolean {
  if (a.current !== b.current || a.renaming !== b.renaming || a.error !== b.error || a.sort !== b.sort || a.nativePin !== b.nativePin) return false
  if (a.row === b.row) return true
  return ROW_FIELDS.every(k => a.row[k] === b.row[k])
}

/** 测试用：比较时覆盖的行字段。 */
export const THREAD_ROW_FIELDS = ROW_FIELDS
