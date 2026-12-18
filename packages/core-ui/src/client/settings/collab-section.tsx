/**
 * F013 T019（`FR-001`、`FR-002`；design §6「任务与协作」）——「任务与协作」设置页：编号前缀、新任务默认审批档、协调者默认载体。
 * 读经 `configForms.get('orkest-core-service')` 的投影，写经 `writeSettingsField`；载体候选取协调服务的 `carriers()`
 * 与组合清单（读不到时只剩「dsh 原生缺省模型」与当前值，页面照常可用，NFR-004）。
 * @module @qiaozhi/orkest-core-ui/client/settings/collab-section
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { collabStyle } from './settings-style.ts'
import type { ApprovalTier, ComboOption } from '@qiaozhi/orkest-core-service/types'

import type { CoreConnection } from '../connection.ts'
import { stateBox } from '../views/styles.ts'
import { COLLAB_COPY, COLLAB_NS, carrierOptionsOf, carrierWriteOf, collabValuesOf, prefixWriteOf, tierOptionsOf, tierWriteOf } from './collab-model.ts'
import type { FieldStatus } from '@qiaozhi/orkest-contracts'
import { fieldStatusText } from '@qiaozhi/orkest-contracts'
import { useFieldWrite } from './field-row.tsx'
import type { ConfigFormsLike, SettingsWriteDeps } from './settings-host.ts'

// v2.0 settings.js 的 prefGroup 与 configRow。字段值、校验与保存状态由真实配置表单提供。
function PreferenceGroup({ title, children }: { title: string; children: ReactNode }) {
  return <section className="pref-group"><h3>{title}</h3><div className="panel">{children}</div></section>
}

function FieldRow({ id, label, effect, status, children }: {
  id: string; label: string; effect: string; status: FieldStatus; children: ReactNode
}) {
  const text = fieldStatusText(status)
  const failed = status.kind !== 'idle' && status.kind !== 'saving' && status.kind !== 'saved'
  return <div className="pref-row" data-settings-field={id}>
    <div className="pref-text">
      {id === 'preset' ? label : <label htmlFor={`orkest-settings-${id}`}>{label}</label>}
      <small>{effect}</small>
    </div>
    <div className="pref-value">{children}</div>
    <div className="pref-error" role={failed ? 'alert' : 'status'} data-settings-status={status.kind}>{text}</div>
  </div>
}

// v2.0 的示例预览。服务尚无策略读写接口，不将演示值提交给配置表单。
function PolicyPreview() {
  return <PreferenceGroup title="自动执行">
    {([
      ['执行限制', '手动确认 · 最多 6 步 · 30 分钟 · $12', '修改限制'],
      ['未指定成员时', '每次确认', '修改'],
    ] as const).map(([label, example, action]) => <div key={label} className="pref-row">
      <div className="pref-text">{label}<small title="设计示例，尚未接入真实策略">{example}</small></div>
      <div className="pref-value">
        <button type="button" className="dsh-btn dsh-btn--outline dsh-btn--sm" data-policy-preview="" title="预览，尚未接入"
          aria-description="示例配置，尚未接入真实策略" disabled>{action}</button>
      </div>
    </div>)}
  </PreferenceGroup>
}

export interface CollabSectionDeps {
  readonly forms: ConfigFormsLike
  readonly write: SettingsWriteDeps
  readonly connection: CoreConnection
}

/** 协调载体候选（连上 Core 之后读一次；读不到为空清单）。 */
function useCarrierCandidates(connection: CoreConnection): { readonly carriers: readonly string[]; readonly combos: readonly ComboOption[] } {
  const session = useSyncExternalStore(connection.subscribe, connection.get)
  const [state, setState] = useState<{ carriers: readonly string[]; combos: readonly ComboOption[] }>({ carriers: [], combos: [] })
  useEffect(() => {
    if (session === undefined) return
    let live = true
    void Promise.all([session.coordinator?.carriers().catch(() => []) ?? Promise.resolve([]), session.api.combos().catch(() => [])])
      .then(([carriers, combos]) => { if (live) setState({ carriers, combos }) })
    return () => { live = false }
  }, [session])
  return state
}

export function collabSectionOf(deps: CollabSectionDeps): (props: { close?: () => void }) => ReactNode {
  return function CollabSection(): ReactNode {
    const form = deps.forms.get(COLLAB_NS)
    const snap = useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
    const values = collabValuesOf(snap.value)
    const [prefix, setPrefix] = useState(values.keyPrefix)
    const latest = useRef(values.keyPrefix)
    latest.current = values.keyPrefix
    useEffect(() => { setPrefix(values.keyPrefix) }, [values.keyPrefix])
    const prefixWrite = useFieldWrite(deps.write)
    const tierWrite = useFieldWrite(deps.write)
    const carrierWrite = useFieldWrite(deps.write)
    // 下拉框改动后先显示新值，写入结束交回生效值（成功由镜像接住，失败已重读）。
    const [pendingTier, setPendingTier] = useState<ApprovalTier | undefined>()
    const [pendingCarrier, setPendingCarrier] = useState<string | undefined>()
    const { carriers, combos } = useCarrierCandidates(deps.connection)
    if (snap.status === 'loading') return <div data-settings-collab="loading" style={stateBox}>正在读取…</div>
    if (snap.status === 'unavailable') return <div data-settings-collab="unavailable" style={stateBox}>Orkest Core 服务没有在运行：启用后可在这里配置</div>
    const disabled = !snap.writable
    const onPrefixBlur = (): void => {
      const next = prefixWriteOf(prefix, values, snap.revision)
      if (next.kind === 'invalid') prefixWrite.show({ kind: 'invalid', text: next.text })
      else if (next.kind === 'write') void prefixWrite.run(next.write).then(o => { if (o.kind !== 'saved') setPrefix(latest.current) })
    }
    return (
      <div data-settings-collab="ready" data-orkest-preferences="">
        <style>{collabStyle}</style>
        <div className="pref-body scroll">
          <PreferenceGroup title="新建任务">
            <FieldRow id="key-prefix" label={COLLAB_COPY.prefixLabel} effect={COLLAB_COPY.prefixEffect} status={prefixWrite.status}>
              <input aria-invalid={prefixWrite.status.kind === 'invalid'} type="text" autoComplete="off" placeholder="ATL" id="orkest-settings-key-prefix" data-settings-input="key-prefix" value={prefix} disabled={disabled} maxLength={10} spellCheck={false}
                onChange={e => { setPrefix(e.target.value) }} onBlur={onPrefixBlur} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
            </FieldRow>
            <FieldRow id="default-tier" label={COLLAB_COPY.tierLabel} effect={COLLAB_COPY.tierEffect} status={tierWrite.status}>
              <select id="orkest-settings-default-tier" data-settings-input="default-tier" value={pendingTier ?? values.defaultTier} disabled={disabled}
                onChange={e => { const v = e.target.value as ApprovalTier; setPendingTier(v); void tierWrite.run(tierWriteOf(v, snap.revision)).finally(() => { setPendingTier(undefined) }) }}>
                {tierOptionsOf().map(o => <option key={o.value} value={o.value}>{o.label}审批</option>)}
              </select>
            </FieldRow>
          </PreferenceGroup>
          {(pendingTier ?? values.defaultTier) === 'auto' && <p className="pref-hint">自动审批会放行成员请求，审批记录保留在会话中。</p>}
          <PreferenceGroup title="协调者">
            <FieldRow id="default-carrier" label={COLLAB_COPY.carrierLabel} effect={COLLAB_COPY.carrierEffect} status={carrierWrite.status}>
              <select id="orkest-settings-default-carrier" data-settings-input="default-carrier" value={pendingCarrier ?? values.carrier} disabled={disabled}
                onChange={e => { const v = e.target.value; setPendingCarrier(v); void carrierWrite.run(carrierWriteOf(v, snap.revision)).finally(() => { setPendingCarrier(undefined) }) }}>
                {carrierOptionsOf(carriers, combos, values.carrier).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </FieldRow>
          </PreferenceGroup>
          <PolicyPreview />
          <PreferenceGroup title="权限">
            <FieldRow id="preset" label="dsh 权限预设" effect={COLLAB_COPY.presetNote} status={{ kind: 'idle' }}>
              <span className="tag" data-settings-preset-note="">仅原生成员</span>
            </FieldRow>
          </PreferenceGroup>
        </div>
      </div>
    )
  }
}
