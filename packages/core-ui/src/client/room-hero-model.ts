/**
 * 2026-10-12 用户要求：新建会话时输入框照 dsh 原生（ui-conversation 的 hero 形态）放在主界面正中——标题、说明与输入框整组垂直居中，
 * 发出第一条消息后落回底部。任务与会话两处一致：会话面「＋」草稿、任务会话 tab 的「＋ 新会话」草稿、还没有任何消息的 Room。
 * 纯函数，node 单测覆盖。
 * @module @qiaozhi/orkest-core-ui/client/room-hero-model
 */
import type { Dispatch, RoomView, Task } from '@qiaozhi/orkest-core-service/types'

import { timelineOf } from './timeline-model.ts'

export const HERO_TITLE = '开始一个会话'
/** 居中页的标题：调用方给了就用它（新建任务页是「开始一个任务」），没给才是缺省的「开始一个会话」（F038-CODE-007）。 */
export const headlineTitleOf = (title: string | undefined): string => title ?? HERO_TITLE

export const SOLO_SUBTITLE = '独立会话'

/** 输入框卡片在居中形态下的最大宽度（与 dsh 原生一致的量级）。 */
export const HERO_MAX_WIDTH = 720

/** Room 已读到且时间线上什么都没有（没有消息、派工、提醒、发送中的派工）：用居中形态。 */
export function isEmptyRoom(view: RoomView | undefined, optimistic: readonly Dispatch[] = []): boolean {
  return view !== undefined && timelineOf(view, optimistic).length === 0 && view.attention.length === 0
}

/** 任务的显示名：标题，没有标题取目标首行；都没有为空串。 */
export function taskNameOf(task: Pick<Task, 'title' | 'goal'> | undefined): string {
  if (task === undefined) return ''
  return task.title?.trim() || task.goal.split('\n')[0]?.trim() || ''
}

/** 标题下的说明：独立会话写明不属于任务；任务会话写任务名（没有标题时取目标首行）。 */
export function heroSubtitleOf(task: Pick<Task, 'title' | 'goal'> | undefined, solo: boolean): string {
  if (solo || task === undefined) return SOLO_SUBTITLE
  const name = taskNameOf(task)
  return name === '' ? '任务会话' : `任务 · ${name}`
}
