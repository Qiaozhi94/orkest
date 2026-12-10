/**
 * 输入框里只读的额度三态（从 composer.tsx 抽出，SOP 文件行数上限）：窗口打满写明后果，但不拦派工、不换组合。
 * 读不到额度时只写「—」，执行器给的口径说明只放在悬停提示里（BUG-20261017008：原先常显一整段开发说明）。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-quota
 */
import type { ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { QUOTA_EXHAUSTED_COPY, quotaOf } from '../copy.ts'
import { muted, T } from './styles.ts'

export function Quota({ executor }: { executor: ExecutorStatus | undefined }) {
  const q = quotaOf(executor)
  return (
    <span data-quota={q.state} title={q.title} style={{ ...muted, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      额度
      {q.state === 'readable'
        ? q.segments.map(s => <span key={s.text} data-quota-window={s.full ? 'full' : ''} style={s.full ? { color: T.error, fontWeight: 600 } : undefined}>{s.text}</span>)
        : <span style={q.state === 'offline' ? { color: T.warnLabel } : undefined}>{q.text}</span>}
      {q.state === 'readable' && q.exhausted && <strong data-quota-consequence="" style={{ color: T.error }}>{QUOTA_EXHAUSTED_COPY}</strong>}
    </span>
  )
}
