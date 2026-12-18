/**
 * F056-CODE-024 —— Evidence 概览摘要纯逻辑：同时兼容中文（阻断/主要/次要/提示）与英文严重度排名，
 * 并提供 `(taskId, requestGen)` 乱序防回滚守卫。
 * @module @qiaozhi/orkest-evidence/client/acceptance-summary-model
 */
import type { AcceptanceView, FindingView } from '../types.ts'

export const SEVERITY_RANK: Readonly<Record<string, number>> = {
  阻断: 4,
  critical: 4,
  主要: 3,
  major: 3,
  次要: 2,
  minor: 2,
  提示: 1,
  info: 1,
}

export function openFindingsOf(view: AcceptanceView): readonly FindingView[] {
  return view.findings.flatMap(g => g.items).filter(f => f.state !== 'resolved' && f.state !== 'dismissed')
}

export function highestSeverityOf(items: readonly Pick<FindingView, 'severity'>[]): string | undefined {
  let best: string | undefined
  let rank = 0
  for (const f of items) {
    const r = SEVERITY_RANK[f.severity] ?? 0
    if (r > rank) {
      rank = r
      best = f.severity
    }
  }
  return best
}

export interface SummaryRequestGuard {
  begin(taskId: string): number
  isLatest(taskId: string, gen: number): boolean
  invalidate(): void
}

/** 仅允许当前 taskId 的最新一次请求落地，防止轮询慢响应覆盖已关闭/更新后的状态。 */
export function createSummaryRequestGuard(): SummaryRequestGuard {
  let gen = 0
  let currentTaskId = ''
  return {
    begin(taskId: string): number {
      currentTaskId = taskId
      gen += 1
      return gen
    },
    isLatest(taskId: string, token: number): boolean {
      return currentTaskId === taskId && token === gen
    },
    invalidate(): void {
      gen += 1
    },
  }
}
