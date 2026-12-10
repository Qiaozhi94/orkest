/**
 * F009 T019 — 概览模型（spec FR-001；基线 §B1，差异见 spec §6）：目标 → 现在 → 下一步 → 简况。
 * 「下一步」取 F005 固定定序的第一条提醒（与投影同一个比较器，`nextStepOf`），其余以「另有 N 项 · 去会话」指向会话 tab；
 * 概览只呈现、不计数（Q-001）。简况只列 Core 事实，插件条目经 `task.facet` 归 F015 / F016。
 * @module @qiaozhi/orkest-core-ui/client/views/task/overview-model
 */
import type { PluginCapabilityState } from '@qiaozhi/orkest-contracts'
import type { AttentionItem, RoomView, TaskListRow } from '@qiaozhi/orkest-core-service/types'

import { TASK_STATUS_COPY } from '../../copy.ts'
import { factTextOf, isInformativeFact } from './activity-model.ts'

export interface OverviewModel {
  readonly goal: string
  readonly now: { readonly status: string; readonly latest?: { readonly text: string; readonly at: string } }
  readonly next: { readonly first?: AttentionItem; readonly restText?: string; readonly emptyText?: string }
  readonly summary: readonly { readonly label: string; readonly value: number }[]
  /** F015：插件经 `task.facet` 贡献的简况条目（按 envelope 的 summary 渲染；能力不可用时照显并标注）。 */
  readonly facets: readonly { readonly text: string; readonly unavailable: boolean }[]
}

/** 与 core-domain `compareAttention` 同一定序：投影已按它排好，这里取第一条并按 sourceKey 去重计剩余（core-ui 不 value-import core-domain）。 */
function nextOf(all: readonly AttentionItem[]): OverviewModel['next'] {
  // F033：弱提醒（讨论结束）不进下一步、不计数（投影给出 weak 标记，UI 不另判）。
  const items = all.filter(i => i.weak !== true)
  const first = items[0]
  if (first === undefined) return { emptyText: '暂无下一步' }
  const rest = new Set(items.map(i => i.sourceKey)).size - 1
  return { first, ...(rest > 0 ? { restText: `另有 ${rest} 项 · 去会话` } : {}) }
}

export function overviewOf(input: {
  readonly goal: string | undefined; readonly goalError?: string; readonly row: TaskListRow; readonly view: RoomView
  /** 能力 id → availability 状态（缺省按可用）。 */
  readonly availability?: (capabilityId: string) => PluginCapabilityState
}): OverviewModel {
  const { row, view } = input
  // 投影 roomTimeline 已按「时间 + 生命周期次序」升序：最后一条即最近活动（与活动副栏同一口径）。
  const latestFact = view.timeline.filter(isInformativeFact).at(-1)
  return {
    // F009-CODE-017：读取失败写明原因，不停在「正在读取」。
    goal: input.goal ?? (input.goalError === undefined ? '正在读取目标…' : `读不到目标：${input.goalError}`),
    now: { status: TASK_STATUS_COPY[row.status] ?? row.status, ...(latestFact === undefined ? {} : { latest: { text: factTextOf(latestFact, view), at: latestFact.at } }) },
    next: nextOf(view.attention),
    summary: [
      { label: '派工', value: view.dispatches.length },
      { label: '成员', value: view.participants.filter(p => p.kind === 'agent' && p.state !== 'left').length },
    ],
    facets: (view.facets ?? []).filter(f => f.subject_kind === 'task' && f.summary !== undefined).map(f => {
      const state = input.availability?.(f.owner_capability) ?? 'available'
      return { text: f.summary!, unavailable: state !== 'available' && state !== 'degraded' }
    }),
  }
}
