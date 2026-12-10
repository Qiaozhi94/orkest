/**
 * F040 UX-001 / UX-002 —— 深度子菜单「不准？」点开的小提示：一句解释 +「重新读取」按钮；读取中按钮置灰写「读取中…」，
 * 失败写一行原因（原档位保留），成功关闭提示（档位随组合清单刷新）。不显示读取时间（用户 2026-10-18）。
 * @module @qiaozhi/orkest-core-ui/client/views/combo-picker/effort-refresh-tip
 */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ModelEffortsRefresh } from '@qiaozhi/orkest-core-service/types'

import { T, muted } from '../styles.ts'
import { effortRefreshExplain } from './effort-refresh-copy.ts'
import type { EffortRefreshTarget } from './effort-refresh-copy.ts'

export function EffortRefreshTip({ target, side, refresh, onClose }: {
  target: EffortRefreshTarget
  side: 'top' | 'bottom'
  refresh: (executorId: string, model: string) => Promise<ModelEffortsRefresh>
  onClose: () => void
}) {
  const [state, setState] = useState<{ readonly status: 'idle' | 'reading' } | { readonly status: 'failed'; readonly reason: string }>({ status: 'idle' })
  const run = (): void => {
    setState({ status: 'reading' })
    refresh(target.executorId, target.model).then(result => {
      if (result.status === 'done') onClose()
      else setState({ status: 'failed', reason: result.reason ?? '读取失败（未给原因）' })
    }, (error: unknown) => { setState({ status: 'failed', reason: error instanceof Error ? error.message : String(error) }) })
  }
  const reading = state.status === 'reading'
  return (
    <div role="dialog" aria-label="深度档位不准？" data-effort-refresh-tip={target.key}
      style={{ position: 'absolute', right: 0, [side === 'top' ? 'bottom' : 'top']: 'calc(100% + 4px)', zIndex: 20, width: 260, padding: '8px 10px', borderRadius: 8, border: `1px solid ${T.border2}`, background: T.layer1, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span data-effort-refresh-explain="" style={{ ...muted, color: T.secondary, lineHeight: 1.5 }}>{effortRefreshExplain(target.executorName)}</span>
      {state.status === 'failed' && <span role="status" data-effort-refresh-error="" style={{ fontSize: 12, color: T.warnLabel }}>{state.reason}</span>}
      <span style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <Button size="sm" variant="ghost" data-effort-refresh-close="" onClick={onClose}>关闭</Button>
        <Button size="sm" variant="outline" data-effort-refresh-run="" disabled={reading} aria-busy={reading} onClick={run}>{reading ? '读取中…' : '重新读取'}</Button>
      </span>
    </div>
  )
}
