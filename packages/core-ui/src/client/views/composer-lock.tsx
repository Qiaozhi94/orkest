/**
 * F011 T028（`UX-006`；基线 `VS-08` 只读输入框三态 + 「任务已归档」）——输入框只读态：会话已结束 / 任务已关闭：重新打开后可继续 /
 * 任务已归档：恢复后可继续 / 正在关闭…。占住输入框的位置，写明原因与出路，不再给发送。
 * @module @qiaozhi/orkest-core-ui/client/views/composer-lock
 */
import type { ComposerLock } from './task/lifecycle-model.ts'
import { muted, T } from './styles.ts'

export function ComposerLockBar({ lock }: { lock: ComposerLock }) {
  return (
    <section aria-label="输入框" data-composer-lock={lock.code} style={{ borderTop: `1px solid ${T.border}`, padding: '8px 12px' }}>
      <textarea aria-label="输入框（只读）" readOnly disabled rows={2} value="" placeholder={lock.text}
        style={{ width: '100%', boxSizing: 'border-box', resize: 'none', font: 'inherit', padding: 8, borderRadius: 6, border: `1px solid ${T.border}`, background: T.layer1, color: T.tertiary }} />
      <div role="status" style={{ ...muted, marginTop: 4 }}>{lock.text}</div>
    </section>
  )
}
