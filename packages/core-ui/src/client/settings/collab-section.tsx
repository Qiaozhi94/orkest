/**
 * F013 T019（`FR-001`、`FR-002`；design §6「任务与协作」）——「任务与协作」设置页：编号前缀、新任务默认审批档、协调者默认载体。
 * 读经 `configForms.get('orkest-core-service')` 的投影，写经 `writeSettingsField`；载体候选取协调服务的 `carriers()`
 * 与组合清单（读不到时只剩「dsh 原生缺省模型」与当前值，页面照常可用，NFR-004）。
 * @module @qiaozhi/orkest-core-ui/client/settings/collab-section
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ApprovalTier, ComboOption } from '@qiaozhi/orkest-core-service/types'

import type { CoreConnection } from '../connection.ts'
import { muted, stateBox } from '../views/styles.ts'
import { COLLAB_COPY, COLLAB_NS, carrierOptionsOf, carrierWriteOf, collabValuesOf, prefixWriteOf, showTaskKeyOf, tierOptionsOf, tierWriteOf } from './collab-model.ts'
import { FieldRow, selectStyle, useFieldWrite } from './field-row.tsx'
import type { ConfigFormsLike, SettingsWriteDeps } from './settings-host.ts'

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
    const showKeyWrite = useFieldWrite(deps.write)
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
      <div data-settings-collab="ready" style={{ display: 'flex', flexDirection: 'column', padding: '0 4px' }}>
        <FieldRow id="show-key" label={COLLAB_COPY.showKeyLabel} effect="控制任务列表和标题中的编号显示" status={showKeyWrite.status}>
          <input type="checkbox" id="orkest-settings-show-key" data-settings-input="show-key" checked={showTaskKeyOf(snap.value)} disabled={disabled}
            onChange={e => { void showKeyWrite.run({ ns: COLLAB_NS, path: ['tasks', 'showKey'], value: e.target.checked, revision: snap.revision }) }} />
        </FieldRow>
        <FieldRow id="key-prefix" label={COLLAB_COPY.prefixLabel} effect={COLLAB_COPY.prefixEffect} status={prefixWrite.status}>
          <Input id="orkest-settings-key-prefix" data-settings-input="key-prefix" value={prefix} disabled={disabled} maxLength={10} spellCheck={false}
            onChange={e => { setPrefix(e.target.value) }} onBlur={onPrefixBlur} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
        </FieldRow>
        <FieldRow id="default-tier" label={COLLAB_COPY.tierLabel} effect={COLLAB_COPY.tierEffect} status={tierWrite.status}>
          <select id="orkest-settings-default-tier" data-settings-input="default-tier" value={pendingTier ?? values.defaultTier} disabled={disabled} style={selectStyle}
            onChange={e => { const v = e.target.value as ApprovalTier; setPendingTier(v); void tierWrite.run(tierWriteOf(v, snap.revision)).finally(() => { setPendingTier(undefined) }) }}>
            {tierOptionsOf().map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </FieldRow>
        <FieldRow id="default-carrier" label={COLLAB_COPY.carrierLabel} effect={COLLAB_COPY.carrierEffect} status={carrierWrite.status}>
          <select id="orkest-settings-default-carrier" data-settings-input="default-carrier" value={pendingCarrier ?? values.carrier} disabled={disabled} style={selectStyle}
            onChange={e => { const v = e.target.value; setPendingCarrier(v); void carrierWrite.run(carrierWriteOf(v, snap.revision)).finally(() => { setPendingCarrier(undefined) }) }}>
            {carrierOptionsOf(carriers, combos, values.carrier).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </FieldRow>
        <p data-settings-preset-note="" style={{ ...muted, marginTop: 12 }}>{COLLAB_COPY.presetNote}</p>
      </div>
    )
  }
}
