/**
 * F013（design §6「写入」）—— 设置页的一行：标签、控件、生效时机，以及字段旁「保存中… / 已保存 / 失败：<原因>」。
 * @module @qiaozhi/orkest-core-ui/client/settings/field-row
 */
import { useState } from 'react'
import type { ReactNode } from 'react'

import { T, muted } from '../views/styles.ts'
import type { SettingsWriteDeps } from './settings-host.ts'
import { fieldStatusText, writeSettingsField } from '@qiaozhi/orkest-contracts'
import type { FieldStatus, FieldWrite, WriteOutcome } from '@qiaozhi/orkest-contracts'

/** 一个字段的写入状态；`run` 发一次写入、更新状态并返回结果（失败时调用方把输入框复位到重读后的生效值）。 */
export function useFieldWrite(deps: SettingsWriteDeps): { readonly status: FieldStatus; readonly run: (write: FieldWrite) => Promise<WriteOutcome>; readonly show: (status: FieldStatus) => void } {
  const [status, setStatus] = useState<FieldStatus>({ kind: 'idle' })
  return {
    status,
    show: setStatus,
    run: async write => {
      setStatus({ kind: 'saving' })
      const outcome = await writeSettingsField(deps, write)
      setStatus(outcome)
      return outcome
    },
  }
}

export function FieldRow({ id, label, effect, status, children }: { id: string; label: string; effect: string; status: FieldStatus; children: ReactNode }): ReactNode {
  const text = fieldStatusText(status)
  const failed = status.kind !== 'idle' && status.kind !== 'saving' && status.kind !== 'saved'
  return (
    <div data-settings-field={id} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '12px 0', borderBottom: `1px solid ${T.border}` }}>
      <label htmlFor={`orkest-settings-${id}`} style={{ color: T.label, fontWeight: 500 }}>{label}</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {children}
        {text !== undefined && <span role={failed ? 'alert' : 'status'} data-settings-status={status.kind} style={{ fontSize: 12, color: failed ? T.error : T.tertiary }}>{text}</span>}
      </div>
      <span style={muted}>{effect}</span>
    </div>
  )
}

export const selectStyle = { font: 'inherit', fontSize: 14, padding: '4px 8px', borderRadius: 6, border: `1px solid ${T.border}`, background: T.layer1, color: T.label } as const
