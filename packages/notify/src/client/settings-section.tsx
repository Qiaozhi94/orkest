/**
 * F013 T022（`FR-007`；design §6「通知」）——「通知」设置页：两个渠道开关、四类开关、桌面正文详细度。每次改动即写、字段旁显示
 * 保存中… / 已保存 / 失败：<原因>（contracts 的 `writeSettingsField` 分类）。
 * @module @qiaozhi/orkest-notify/client/settings-section
 */
import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { fieldStatusText, writeSettingsField } from '@qiaozhi/orkest-contracts'
import type { ConfigFormsLike, FieldStatus, FieldWrite, SettingsWriteDeps } from '@qiaozhi/orkest-contracts'

import { NOTIFY_NOT_RUNNING, NOTIFY_NS, NOTIFY_ROW_SUMMARY, NOTIFY_SETTINGS_COPY, detailWriteOf, notifyValuesOf, switchRowsOf, switchWriteOf } from './settings-model.ts'
import type { SwitchRow } from './settings-model.ts'

const C = {
  label: 'var(--dsw-alias-label-primary)', tertiary: 'var(--dsw-alias-label-tertiary)', border: 'var(--dsw-alias-border-l1)',
  error: 'var(--dsw-alias-state-error-primary)', layer1: 'var(--dsw-alias-bg-layer-1)',
} as const
const muted = { color: C.tertiary, fontSize: 12 } as const

/** 一个字段的写入：改动后先显示新值（`pending`），写入结束交回生效值（成功由镜像接住，失败已重读）。 */
function useWrite<V>(deps: SettingsWriteDeps): { readonly status: FieldStatus; readonly pending: V | undefined; readonly run: (w: FieldWrite, shown: V) => void } {
  const [status, setStatus] = useState<FieldStatus>({ kind: 'idle' })
  const [pending, setPending] = useState<V | undefined>()
  return {
    status, pending,
    run: (w, shown) => { setPending(shown); setStatus({ kind: 'saving' }); void writeSettingsField(deps, w).then(o => { setStatus(o); setPending(undefined) }) },
  }
}

function Status({ status }: { status: FieldStatus }): ReactNode {
  const text = fieldStatusText(status)
  if (text === undefined) return null
  const failed = status.kind !== 'saving' && status.kind !== 'saved'
  return <span role={failed ? 'alert' : 'status'} data-settings-status={status.kind} style={{ fontSize: 12, color: failed ? C.error : C.tertiary }}>{text}</span>
}

function Switch({ deps, row, revision, disabled }: { deps: SettingsWriteDeps; row: SwitchRow; revision: number | undefined; disabled: boolean }): ReactNode {
  const w = useWrite<boolean>(deps)
  return (
    <div data-settings-field={`notify.${row.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '10px 0', borderBottom: `1px solid ${C.border}` }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, color: C.label, cursor: disabled ? 'default' : 'pointer' }}>
        <input type="checkbox" data-settings-input={`notify.${row.id}`} checked={w.pending ?? row.on} disabled={disabled} onChange={e => { w.run(switchWriteOf(row, e.target.checked, revision), e.target.checked) }} />
        <span style={{ fontWeight: 500 }}>{row.label}</span>
        <Status status={w.status} />
      </label>
      <span style={{ ...muted, paddingLeft: 24 }}>{row.note}</span>
    </div>
  )
}

export function notifySectionOf(deps: { readonly forms: ConfigFormsLike; readonly write: SettingsWriteDeps }): () => ReactNode {
  return function NotifySettingsSection(): ReactNode {
    const form = deps.forms.get(NOTIFY_NS)
    const snap = useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
    const detail = useWrite<'minimal' | 'title'>(deps.write)
    if (snap.status === 'loading') return <div data-settings-notify="loading" style={{ ...muted, padding: 16 }}>{NOTIFY_SETTINGS_COPY.loading}</div>
    if (snap.status === 'unavailable') return <div data-settings-notify="unavailable" style={{ ...muted, padding: 16 }}>{NOTIFY_SETTINGS_COPY.unavailable}</div>
    const values = notifyValuesOf(snap.value)
    const rows = switchRowsOf(values)
    const disabled = !snap.writable
    const heading = (text: string): ReactNode => <h4 style={{ margin: '16px 0 4px', color: C.label, fontSize: 15 }}>{text}</h4>
    return (
      <div data-settings-notify="ready" style={{ display: 'flex', flexDirection: 'column', padding: '0 4px' }}>
        <p style={{ ...muted, margin: 0 }}>{NOTIFY_SETTINGS_COPY.effect}</p>
        {heading(NOTIFY_SETTINGS_COPY.channels)}
        {rows.channels.map(r => <Switch key={r.id} deps={deps.write} row={r} revision={snap.revision} disabled={disabled} />)}
        {heading(NOTIFY_SETTINGS_COPY.kinds)}
        {rows.kinds.map(r => <Switch key={r.id} deps={deps.write} row={r} revision={snap.revision} disabled={disabled} />)}
        {heading(NOTIFY_SETTINGS_COPY.detail)}
        <div data-settings-field="notify.desktopDetail" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <select data-settings-input="notify.desktopDetail" value={detail.pending ?? values.desktopDetail} disabled={disabled}
            style={{ font: 'inherit', fontSize: 14, padding: '4px 8px', borderRadius: 6, border: `1px solid ${C.border}`, background: C.layer1, color: C.label, maxWidth: 520 }}
            onChange={e => { const v = e.target.value === 'title' ? 'title' : 'minimal'; detail.run(detailWriteOf(v, snap.revision), v) }}>
            <option value="minimal">{NOTIFY_SETTINGS_COPY.detailMinimalLabel}</option>
            <option value="title">{NOTIFY_SETTINGS_COPY.detailTitleLabel}</option>
          </select>
          <Status status={detail.status} />
        </div>
        <p data-settings-detail-note="" style={{ ...muted, margin: '4px 0 0' }}>{(detail.pending ?? values.desktopDetail) === 'title' ? NOTIFY_SETTINGS_COPY.detailTitle : NOTIFY_SETTINGS_COPY.detailMinimal}</p>
      </div>
    )
  }
}

/** F013 T024：插件面板行详情配置页——`summary` 一句话；`page` 在服务时给与设置页同一组件，拿不到 `form`（行停用 / 启动失败）时写明没在运行。 */
export function notifyRowConfigOf(page: unknown): (props: { readonly view?: 'summary' | 'page'; readonly form?: unknown }) => ReactNode {
  const Page = page as () => ReactNode
  return function NotifyRowConfig({ view, form }): ReactNode {
    if (view === 'summary') return NOTIFY_ROW_SUMMARY
    if (form === undefined) return <p data-row-config-off="" style={{ ...muted, margin: 0 }}>{NOTIFY_NOT_RUNNING}</p>
    return <Page />
  }
}
