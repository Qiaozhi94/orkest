/**
 * F013 T024（`FR-010`、`FR-012`；design §2 / §6「插件详情配置页」）—— dsh 插件面板行详情里的配置页（`plugins.row.config`）。
 *
 * `view: 'summary'` 给一句话摘要；`view: 'page'` 给与设置页同一组件。拿不到 `form`（命名空间不在服务：该行被停用或启动失败）时写明
 * 「这个插件没有在运行，启用后可在这里配置」，执行器行再列运行时视图里的生效值。Core 三行顶部写「不要单独停用」（FR-012）。
 * @module @qiaozhi/orkest-core-ui/client/settings/row-config
 */
import { Fragment, useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import type { RowKind } from '../plugin-bundles.ts'
import { T, muted } from '../views/styles.ts'
import { ExecutorGroupFor } from './executors-section.tsx'
import type { SectionDeps } from './install-settings.ts'
import { ROW_CONFIG_COPY, rowSummaryOf } from './row-config-model.ts'

type RuntimeRows = readonly { readonly executorId: string; readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[] }[]

function EffectiveValues({ deps, executorId }: { deps: SectionDeps; executorId: string | undefined }): ReactNode {
  const session = useSyncExternalStore(deps.connection.subscribe, deps.connection.get)
  const [rows, setRows] = useState<RuntimeRows>([])
  useEffect(() => {
    if (session === undefined || executorId === undefined) return
    let live = true
    session.api.runtimeView().then(v => { if (live) setRows(v.executors) }, () => undefined)
    return () => { live = false }
  }, [session, executorId])
  const items = rows.find(r => r.executorId === executorId)?.effectiveConfig ?? []
  if (items.length === 0) return null
  return (
    <dl data-row-config-effective="" style={{ margin: '8px 0 0', display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 12px', fontSize: 13 }}>
      {items.map(i => <Fragment key={i.label}><dt style={{ color: T.tertiary }}>{i.label}</dt><dd style={{ margin: 0, wordBreak: 'break-all' }}>{i.value}</dd></Fragment>)}
    </dl>
  )
}

export function rowConfigOf(deps: SectionDeps, row: { readonly rowId: string; readonly kind: RowKind }, collab: (props: { close?: () => void }) => ReactNode): (props: { view?: 'summary' | 'page'; form?: unknown }) => ReactNode {
  return function OrkestRowConfig({ view, form }): ReactNode {
    if (view === 'summary') return rowSummaryOf(row.rowId)
    const Collab = collab
    const served = form !== undefined
    return (
      <div data-row-config={row.rowId} data-row-config-served={served ? 'true' : 'false'} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {row.kind !== 'executor' && <p data-row-config-core-hint="" role="note" style={{ margin: 0, padding: '8px 12px', borderRadius: 8, background: T.warnBg, color: T.warnLabel, fontSize: 13 }}>{ROW_CONFIG_COPY.coreHint}</p>}
        {!served && row.kind !== 'core' && <p data-row-config-off="" style={{ ...muted, margin: 0 }}>{ROW_CONFIG_COPY.notRunning}</p>}
        {row.kind === 'core' && <p style={{ ...muted, margin: 0 }}>{ROW_CONFIG_COPY.noFields}</p>}
        {row.kind === 'core-service' && served && <Collab />}
        {row.kind === 'executor' && (served ? <ExecutorGroupFor deps={deps} ns={row.rowId} /> : <EffectiveValues deps={deps} executorId={executorIdOfRow(row.rowId)} />)}
      </div>
    )
  }
}

const executorIdOfRow = (rowId: string): string | undefined => (rowId.startsWith('orkest-executor-') && rowId !== 'orkest-executor-shared' ? rowId.slice('orkest-executor-'.length) : undefined)
