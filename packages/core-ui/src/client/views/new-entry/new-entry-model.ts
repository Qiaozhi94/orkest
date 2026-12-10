/**
 * F038 T017（`FR-007` / `UX-003`；design §2 / §6）—— 居中新建页的纯模型：三种上下文（任务 / 独立会话 / 任务内会话）的
 * 文案、审批档可编辑性、可用动作（发送 / 仅创建）与发送前校验。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-model
 */
import type { ApprovalTier } from '@qiaozhi/orkest-core-service/types'


export type NewEntryContext = { readonly kind: 'task' } | { readonly kind: 'room'; readonly taskId?: string; readonly taskTitle?: string }
export type NewEntryAction = 'send' | 'create'

export interface NewEntryCopy {
  readonly title: string
  readonly subtitle?: string
  readonly placeholder: string
}

export const NEW_ENTRY_COPY = {
  taskTitle: '开始一个任务',
  taskPlaceholder: '这个任务要达成什么？',
  roomTitle: '开始一个会话',
  roomSoloSubtitle: '独立会话',
  roomPlaceholder: '写下要聊的事，@ 一位成员',
  projectChipTitle: '任务在项目的主目录里工作；第一次派工后不能更换',
  /** F053 UX-002：独立会话随首条消息建好、立即派工，之后不能更换项目。 */
  roomProjectChipTitle: '成员在项目的主目录里工作；建好后不能更换',
  projectMenuLabel: '选择项目',
  onlyCreate: '仅创建',
  goalEmptyTask: '先补充目标：要做什么、什么算做完',
  goalEmptyRoom: '先写点什么再发',
  comboMissing: '先 @ 一个执行组合',
  comboMissingTask: '先选一个执行模型',
} as const

export function newEntryCopy(context: NewEntryContext): NewEntryCopy {
  if (context.kind === 'task') return { title: NEW_ENTRY_COPY.taskTitle, placeholder: NEW_ENTRY_COPY.taskPlaceholder }
  return {
    title: NEW_ENTRY_COPY.roomTitle,
    subtitle: context.taskId === undefined ? NEW_ENTRY_COPY.roomSoloSubtitle : `任务 · ${context.taskTitle ?? ''}`,
    placeholder: NEW_ENTRY_COPY.roomPlaceholder,
  }
}

/** 审批档：任务与独立会话可选（写 Room）；任务内会话随任务、只读。 */
export const tierEditableOf = (context: NewEntryContext): boolean => context.kind === 'task' || context.taskId === undefined

/**
 * F052-CODE-001（FR-011）：组合选择按哪一档置灰。可改档的上下文（新建任务 / 独立会话）按所选或已读回的默认档（默认档没读回不判）；
 * 任务内新会话随任务，**只**按任务的档（`scopeTier` = 同任务会话 `RoomView.approvalTier`，即 Core `tierOfScope`）——读不到就不判、
 * 交给 Core 入口拒绝，绝不拿新建默认档顶替（任务严格档而默认标准档时会放过 dsh 原生，反过来会误灰合法组合）。
 */
export function pickerTierOf(context: NewEntryContext, shown: ApprovalTier | 'default', scopeTier: ApprovalTier | undefined): ApprovalTier | undefined {
  if (tierEditableOf(context)) return shown === 'default' ? undefined : shown
  return scopeTier
}

/** F013（DOC-010）：Core 的默认审批档读回之前的显示文案。 */
export const TIER_DEFAULT_LABEL = '默认'

/** `coreFacts()` 的读取状态里本页关心的那一项。 */
export type DefaultTierState = { readonly status: 'loading' } | { readonly status: 'error' } | { readonly status: 'ready'; readonly tier: ApprovalTier }

/**
 * F013（FR-004 / UX-006 / DOC-010）：新建页的审批档。用户动过 → 显示并带上所选；读回 Core 默认档 → 显示它；
 * 读回之前或读失败 → 显示「默认」。没动过档位时发送一律**不带档**（服务端按当时的默认档写进新记录）。读回晚于用户选择时不覆盖。
 *
 * F013-CODE-003：发送的档与幂等键的档位分量（`keyTier`）只随用户意图变，不随读回变——否则首次发送在读回之前、客户端失败而服务端已建成，
 * 读回之后重试换了新键（或同键改带显式档），会建出第二个任务、多占一个编号。
 */
export function tierChoiceOf(picked: ApprovalTier | undefined, facts: DefaultTierState): { readonly shown: ApprovalTier | 'default'; readonly send: ApprovalTier | undefined; readonly keyTier: ApprovalTier | 'default' } {
  if (picked !== undefined) return { shown: picked, send: picked, keyTier: picked }
  return { shown: facts.status === 'ready' ? facts.tier : 'default', send: undefined, keyTier: 'default' }
}

/** 本上下文可用的动作：任务有「发送」与「仅创建」，会话只有「发送」。 */
export const actionsOf = (context: NewEntryContext): readonly NewEntryAction[] => (context.kind === 'task' ? ['send', 'create'] : ['send'])

/**
 * 发送前校验（Remote 入参不经类型检查，先在边界给原因）：目标/正文非空；「发送」还需要选好执行组合
 * （「仅创建」只建任务、不派工，不需要组合）。
 */
export function blockerOf(context: NewEntryContext, input: { readonly goal: string; readonly comboRef: string | undefined; readonly action: NewEntryAction }): string | undefined {
  if (input.goal.trim() === '') return context.kind === 'task' ? NEW_ENTRY_COPY.goalEmptyTask : NEW_ENTRY_COPY.goalEmptyRoom
  if (input.action === 'send' && input.comboRef === undefined) return context.kind === 'task' ? NEW_ENTRY_COPY.comboMissingTask : NEW_ENTRY_COPY.comboMissing
  return undefined
}

// ---------------------------------------------------------------- 幂等键（F038-CODE-008）

/** 决定「这是不是同一次提交」的输入：动作 + 目标 + 档位 + 行为 + 所选模型组合。任一变了就是另一次提交，必须换键。 */
export interface KeyParts {
  readonly goal: string
  readonly tier: string
  readonly behavior: string
  readonly comboRef: string | undefined
  /** 其它会改变这次提交内容的输入（如附件的名字与大小）：变了也换键。 */
  readonly extra?: string
}

/**
 * 幂等键环：同一份输入重试沿用同一个键（命中同一次创建，不会建出第二个任务）；输入变了换新键——
 * 否则 Core 对同键异参返回 `idempotency_conflict`，用户改了目标 / 换了组合后永远发不出去。
 * 发送与「仅创建」各带后缀、互不命中。键只含 uuid 与后缀，path-safe。
 */
export function createKeyRing(newId: () => string): { readonly keyFor: (action: NewEntryAction, parts: KeyParts) => string } {
  let current = { sig: '', key: newId() }
  return {
    keyFor(action, parts) {
      const sig = JSON.stringify([action, parts.goal.trim(), parts.tier, parts.behavior, parts.comboRef ?? null, parts.extra ?? ''])
      if (current.sig !== sig) current = { sig, key: newId() }
      return `${current.key}-${action}`
    },
  }
}

// ---------------------------------------------------------------- 任务页首派结果（F038-CODE-008 / 016 / 034）

/** `startTask` 的返回里本页关心的最小面（不 value-import Core）。 */
export type StartTaskOutcomeInput =
  | { readonly ok: true; readonly task: { readonly task_id: string }; readonly room: { readonly room_id: string } }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly taskId?: string }

export type TaskStartOutcome =
  /** 任务建好、首派发出：进它的会话。 */
  | { readonly kind: 'created'; readonly roomId: string; readonly taskId: string }
  /** 首派被拒但任务已建（Core 回带 taskId）：切到该任务的会话重试，并把拒绝原因带过去显示（spec §3 边界）。 */
  | { readonly kind: 'switch'; readonly roomId: string; readonly taskId: string; readonly notice: string }
  /** 任务没建成（预检被拒、同键异参等）：留在新建页显示原因。 */
  | { readonly kind: 'stay'; readonly error: string }

/**
 * 首派结果怎么处置。`tasks` 是任务列表投影（取已建任务的会话 id）；任务已建但列表还没推送到时留在新建页，
 * 并写明「任务已建」——不能让用户以为什么都没发生（也不重复建：键不变，重试命中同一任务）。
 */
export function taskStartOutcomeOf(out: StartTaskOutcomeInput, tasks: readonly { readonly taskId: string; readonly roomId?: string }[]): TaskStartOutcome {
  if (out.ok) return { kind: 'created', roomId: out.room.room_id, taskId: out.task.task_id }
  if (out.taskId === undefined) return { kind: 'stay', error: out.message }
  const roomId = tasks.find(t => t.taskId === out.taskId)?.roomId
  return roomId === undefined
    ? { kind: 'stay', error: `${out.message}（任务已建，稍后会出现在左栏，可从那里进入重试）` }
    : { kind: 'switch', roomId, taskId: out.taskId, notice: out.message }
}

/** 首派被拒切到已建任务时带过去的提示（只属于那个任务，切走就不再显示）。 */
export interface EntryNotice { readonly taskId: string; readonly text: string }

/** 当前选中任务该显示的提示：只显示属于它的；提示属于别的任务（用户已切走）→ 不显示。 */
export function entryNoticeFor(notice: EntryNotice | undefined, selectedTaskId: string | undefined): string | undefined {
  return notice !== undefined && notice.taskId === selectedTaskId ? notice.text : undefined
}

// ---------------------------------------------------------------- 卡片底部的下拉（FR-007：附加、审批档、行为、模型组合、发送）

export type NewEntryBehavior = 'implement' | 'discuss' | 'verify'

export const BEHAVIOR_LABEL: Readonly<Record<NewEntryBehavior, string>> = { implement: '实现', discuss: '讨论', verify: '检视' }

/** 首派行为选项：任务只有实现 / 讨论（`startTask` 约定），会话可讨论 / 检视 / 实现。 */
export function behaviorOptionsOf(context: NewEntryContext): readonly { readonly id: NewEntryBehavior; readonly label: string }[] {
  const ids: readonly NewEntryBehavior[] = context.kind === 'task' ? ['implement', 'discuss'] : ['discuss', 'verify', 'implement']
  return ids.map(id => ({ id, label: BEHAVIOR_LABEL[id] }))
}

/** 任务页没有「检视」：快捷起手若带检视，落到实现（任务的首派只有实现 / 讨论）。 */
export const behaviorForContext = (context: NewEntryContext, b: NewEntryBehavior): NewEntryBehavior => (context.kind === 'task' && b === 'verify' ? 'implement' : b)

/** 发送结果是否算「已发出」（成功才清本机草稿；被拒时草稿保留，原样重发命中同一会话）。 */
export const clearDraftAfterSend = (result: { readonly ok: boolean }): boolean => result.ok === true
