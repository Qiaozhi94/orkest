/**
 * F014 T023（spec FR-013）：组合表——档次与来源，悬停看依据，经 `overrideTier` 覆盖（之后协调调用不改写）。「仅协调」行不能改（覆盖接口只收派工目标）。
 * BUG-20261109003：照基线 VS-27 / VS-28——档次格只写「strong（自动）」，能改的行把这段字做成 dsh `Menu` 的触发键（基线没画控件，不用浏览器原生下拉）；
 * 「仅协调」「不可派工 · 原因」是行内胶囊（`.rt-combo-tag`）；adapter 页的组合表四列（组合 / 模型 / 深度 / 档次），额度只在概览。
 * F048：`grouped` 时按「执行器 + 模型」折叠（FR-003，口径在 `combo-groups.ts`）；执行器离线的组合胶囊只写「执行器离线」（FR-002）；档次「▾」悬停才出现（FR-005，样式）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/combo-table
 */
import { Fragment, useState } from 'react'

import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboTierValue } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi } from '../../data/api.ts'
import { COMBO_TIER_OPTIONS, comboGroupsOf, comboTagOf, effortTagsOf } from './runtime-model.ts'
import type { ComboGroup, ComboRow, ComboTag as Tag } from './runtime-model.ts'
import { QuotaText, Table } from './runtime-parts.tsx'

function TierCell({ row, coordinator }: { row: ComboRow; coordinator: CoordinatorApi | undefined }) {
  const [error, setError] = useState<string | undefined>()
  const [open, setOpen] = useState(false)
  const canEdit = row.overridable && coordinator !== undefined
  const change = (tier: ComboTierValue): void => {
    setError(undefined)
    void coordinator?.overrideTier(row.comboRef, tier).then(r => { if ('ok' in r && r.ok === false) setError(r.message) }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)) })
  }
  const text = <span data-combo-tier={row.tierValue ?? 'none'} title={row.tierBasis}>{row.tierText}</span>
  return (
    <>
      {canEdit
        ? (
          <Menu
            open={open} portal align="start" items={COMBO_TIER_OPTIONS.map(t => ({ id: t, label: <span data-combo-tier-option={t}>{t}</span> }))} {...(row.tierValue === undefined ? {} : { selectedId: row.tierValue })}
            onClose={() => { setOpen(false) }} onSelect={id => { setOpen(false); if (id !== row.tierValue) change(id as ComboTierValue) }}
            anchor={<button type="button" className="rt-tier" data-combo-tier-menu={row.comboRef} aria-haspopup="menu" aria-expanded={open} aria-label={`改 ${row.label} 的档次`} onClick={() => { setOpen(!open) }}>{text}<i aria-hidden="true">▾</i></button>}
          />
        )
        : text}
      {error !== undefined && <span className="rt-tier-error" role="alert">{error}</span>}
    </>
  )
}

function TagPill({ tag }: { tag: Tag | undefined }) {
  if (tag === undefined) return null
  if (tag.kind === 'coordinator') return <span className="rt-combo-tag" data-combo-coordinator-only="" title={tag.title}>{tag.text}</span>
  return <span className="rt-combo-tag off" data-combo-blocked="" title={tag.title}>{tag.text}</span>
}

function ComboRowView({ row, coordinator, detail, sub }: { row: ComboRow; coordinator: CoordinatorApi | undefined; detail: boolean; sub: boolean }) {
  return (
    <tr data-runtime-combo-row={row.comboRef} data-runtime-combo-state={row.coordinatorOnly ? 'coordinator' : row.dispatchable ? 'dispatchable' : 'blocked'} className={sub ? 'rt-sub' : undefined}>
      <td>{row.label}<TagPill tag={comboTagOf(row)} />{row.dispatchable && row.reason !== undefined && <small className="rt-why">{row.reason}</small>}</td>
      {detail && <td>{row.model}</td>}
      {detail && <td>{row.effort}</td>}
      <td><TierCell row={row} coordinator={coordinator} /></td>
      {!detail && <td><QuotaText quota={row.quota} /></td>}
    </tr>
  )
}

/** 模型行的深度标签：截断口径在纯模型 `effortTagsOf`（超过上限列前若干个 +「+n」，悬停看全部）。 */
function EffortTags({ efforts }: { efforts: readonly string[] }) {
  const { shown, title } = effortTagsOf(efforts)
  return <span className="rt-efforts" title={title}>{shown.map(x => <span key={x} className="rt-combo-tag" data-effort-tag="">{x}</span>)}</span>
}

function GroupQuota({ group }: { group: ComboGroup }) {
  const q = group.quota
  if (q === undefined || !('mixed' in q)) return <QuotaText quota={q} />
  return <span data-quota="mixed" className="dd-quota" title={q.title} {...(q.exhausted ? { 'data-quota-short': '' } : {})}><span className={q.exhausted ? 'q-seg full' : 'q-seg'}>见展开</span></span>
}

/**
 * 模型行（UX-001）：切换只挂在行上；展开按钮负责可聚焦与键盘（Enter / Space 触发按钮的原生 click 冒泡到行），自身不另挂切换——点哪儿都恰好切换一次。
 */
function GroupRow({ group, open, detail, onToggle }: { group: ComboGroup; open: boolean; detail: boolean; onToggle: () => void }) {
  const n = group.rows.length
  return (
    <tr className="rt-group" data-runtime-combo-group={group.key} data-expanded={open ? 'true' : 'false'} data-runtime-combo-count={n} data-runtime-combo-dispatchable={group.dispatchable} onClick={onToggle}>
      <td>
        <button type="button" className="rt-group-toggle" data-combo-group-toggle={group.key} aria-expanded={open} aria-label={open ? `收起 ${group.label} 的深度` : `展开 ${group.label} 的 ${String(n)} 个深度`}>
          <i aria-hidden="true">{open ? '▾' : '▸'}</i>{group.label}
        </button>
        <TagPill tag={group.tag} />
        {!detail && <EffortTags efforts={group.efforts} />}
      </td>
      {detail && <td>{group.rows[0]?.model}</td>}
      {detail && <td><EffortTags efforts={group.efforts} /></td>}
      <td><span data-combo-group-tier="" title={group.tierTitle}>{group.tierText}</span></td>
      {!detail && <td><GroupQuota group={group} /></td>}
    </tr>
  )
}

/**
 * @param detail - 适配器页多「模型 / 深度」两列、没有额度列（基线 VS-28）；概览是组合、档次、额度（VS-27）。
 * @param grouped - 按模型折叠（F048 FR-003）：概览与 CLI 类 adapter 页开，dsh 原生页不开。展开状态只在本组件内，卸载（切 tab）即回到折叠。
 */
export function ComboTable({ rows, coordinator, detail, grouped = false, name }: { rows: readonly ComboRow[]; coordinator: CoordinatorApi | undefined; detail: boolean; grouped?: boolean; name: string }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  if (rows.length === 0) return <p data-runtime-empty={`combos-${name}`} className="rt-note">没有可列出的执行组合</p>
  const toggle = (key: string): void => {
    setExpanded(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })
  }
  return (
    <Table head={detail ? ['组合', '模型', '深度', '推荐档次'] : ['组合', '档次', '额度']} data-runtime-table={`combos-${name}`}>
      {grouped
        ? comboGroupsOf(rows).map(g => {
          if (g.rows.length === 1) return <ComboRowView key={g.key} row={g.rows[0] as ComboRow} coordinator={coordinator} detail={detail} sub={false} />
          const open = expanded.has(g.key)
          return (
            <Fragment key={g.key}>
              <GroupRow group={g} open={open} detail={detail} onToggle={() => { toggle(g.key) }} />
              {open && g.rows.map(r => <ComboRowView key={r.comboRef} row={r} coordinator={coordinator} detail={detail} sub />)}
            </Fragment>
          )
        })
        : rows.map(r => <ComboRowView key={r.comboRef} row={r} coordinator={coordinator} detail={detail} sub={false} />)}
    </Table>
  )
}
