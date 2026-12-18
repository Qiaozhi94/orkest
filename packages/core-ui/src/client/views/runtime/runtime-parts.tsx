/**
 * F014 T021：运行时工作面的小部件（状态点、额度、表格、节标题）。额度显示与组合菜单同一个 `quotaOf` 结果（FR-006）。
 * BUG-20261109003 起样式全部来自 `runtime-style.ts`（照基线的类名），这里不再写行内样式。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/runtime-parts
 */
import type { ReactNode } from 'react'

import type { RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'

import { windowName } from '../../copy.ts'
import type { QuotaView } from '../../copy.ts'
import { adapterQuotaOf, resetAtTextOf } from './runtime-model.ts'
import type { StatusKind, StatusLine } from './runtime-model.ts'

/** 状态点（基线 `.rt-dot`）：在线绿、停用灰、离线 / 未知 / 不可用黄、启动失败红。 */
export function Dot({ kind }: { kind: StatusKind }) {
  return <span data-rt-dot={kind} className={kind === 'online' ? 'rt-dot' : `rt-dot ${kind}`} />
}

/**
 * @param reasonLine - 概览用（F048 FR-002）：离线时首行只写「离线」、原因另起单行省略的一行（悬停看全文）；状态未知的文字不拆、只做单行省略。
 */
export function Status({ status, children, reasonLine }: { status: StatusLine; children?: ReactNode; reasonLine?: boolean }) {
  if (reasonLine !== true) return <span data-rt-status={status.kind} title={status.why}><Dot kind={status.kind} />{status.text}{children}</span>
  return (
    <>
      <span data-rt-status={status.kind} className="rt-status" title={status.why}><Dot kind={status.kind} /><span className="rt-status-text">{status.text}</span>{children}</span>
      {status.kind === 'offline' && status.why !== undefined && <small className="rt-why rt-reason" data-runtime-reason="" title={status.why}>{status.why}</small>}
    </>
  )
}

/**
 * 额度（基线 `.dd-quota`）：逐段，打满的段用错误色；「不足」是这一格的状态（`data-quota-short`，FR-006），不另写一个字。
 */
export function QuotaText({ quota }: { quota: QuotaView | undefined }) {
  if (quota === undefined) return <span data-quota="unknown" className="dd-quota">—</span>
  if (quota.state !== 'readable') return <span data-quota={quota.state} className={`dd-quota ${quota.state}`} title={quota.title}>{quota.text}</span>
  return (
    <span data-quota="readable" className="dd-quota" title={quota.title === '' ? undefined : quota.title} {...(quota.exhausted ? { 'data-quota-short': '' } : {})}>
      {quota.segments.map(s => <span key={s.text} data-quota-window={s.full ? 'full' : ''} className={s.full ? 'q-seg full' : 'q-seg'}>{s.text}</span>)}
    </span>
  )
}

/** 账号清单按已用百分比展示，重置时间仍取执行器报告的读数。 */
export function AccountQuota({ executor, inventory = false }: { executor: RuntimeExecutorView; inventory?: boolean }) {
  const windows = executor.online ? executor.rateLimits : undefined
  if (windows === undefined) {
    return <span data-quota={executor.rateLimitsUnavailable === undefined ? 'unknown' : 'unavailable'} className="rt-muted" title={executor.rateLimitsNote ?? executor.rateLimitsUnavailable ?? executor.reason}>{executor.rateLimitsUnavailable === undefined ? '额度暂无法读取' : inventory ? '执行器不提供额度' : '额度未报告'}</span>
  }
  if (windows.length === 0) return <QuotaText quota={adapterQuotaOf(executor)} />
  const exhausted = windows.some(w => (w.usedPercent ?? 0) >= 100)
  return (
    <ul className={inventory ? 'quota-windows' : 'rt-quota-windows'} data-quota="readable" data-quota-short={exhausted ? '' : undefined}>
      {windows.map((w, index) => {
        const used = w.usedPercent === undefined ? undefined : Math.max(0, Math.min(100, Math.round(w.usedPercent * 10) / 10))
        if (inventory) return <li key={`${w.label}-${index}`} className="quota-row" data-quota-window={used === 100 ? 'full' : undefined}>
          <span className="quota-value">
            <span className="quota-label">{windowName(w.label)} 已用</span>{' '}
            <span className="quota-meter" aria-hidden="true">{used !== undefined && <span style={{ width: `${used}%` }} />}</span>
            <span className="quota-pct">{used === undefined ? '未知' : `${used}%`}</span>
          </span>
          {w.resetsAt !== undefined && <span className="quota-reset">重置 {resetAtTextOf(w.resetsAt)}</span>}
        </li>
        return <li key={`${w.label}-${index}`} data-quota-window={(w.usedPercent ?? 0) >= 100 ? 'full' : undefined}><span>{windowName(w.label)} {used === undefined ? '已用未知' : `已用 ${used}%`}</span>{w.resetsAt === undefined ? null : <small>重置 {resetAtTextOf(w.resetsAt)}</small>}</li>
      })}
    </ul>
  )
}

/** 节标题（基线 `.rt-h`）：标题 + 灰色小字说明。 */
export function Heading({ children, note, ...data }: { children: ReactNode; note?: ReactNode } & Record<`data-${string}`, string>) {
  return <h2 className="rt-h" {...data}>{children}{note === undefined ? null : <small>{note}</small>}</h2>
}

/** 信息行（基线 `.rt-line`）：左侧 72px 灰色标签。 */
export function Line({ label, children, className, ...data }: { label: string; children?: ReactNode; className?: string } & Record<`data-${string}`, string>) {
  return <p className={className === undefined ? 'rt-line' : `rt-line ${className}`} {...data}><small>{label}</small>{children}</p>
}

export function Table({ head, children, className, ...data }: { head: readonly string[]; children: ReactNode; className?: string } & Record<`data-${string}`, string>) {
  return (
    <table {...data} className={className === undefined ? 'rt-table' : `rt-table ${className}`}>
      <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  )
}
