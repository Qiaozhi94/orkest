/**
 * F055 T009（FR-006 / FR-007 / AC-006 / AC-008 / SC-002）：
 * 推荐档次板块（默认折叠）：
 * - 先选账号作用域（dsh Menu 下拉，同名账号附稳定 ID，零原生 `<select>`）；
 * - 按模型搜索，选中单个模型后仅列出该模型的思考深度与档次来源；
 * - 模型名称旁放 dsh Menu 下拉「参与推荐 / 仅手动派工」，一次设置覆盖该账号下该模型全部深度；
 * - 档次覆盖复用 dsh SegmentedControl，仅写入精确 comboRef。
 */
import { useMemo, useState } from 'react'
import { Button, DisclosureRow, Input, Menu, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboTierValue, ModelRecommendRuleView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi } from '../../data/api.ts'
import type { RuntimeManagementApi } from '../../data/runtime-api.ts'
import { accountDisplayLabelOf, isModelRecommendableInView, modelsForAccountOf } from './model.ts'
import type { RuntimeFamilyItem } from './model.ts'

const TIER_OPTIONS: readonly { readonly value: ComboTierValue; readonly label: string }[] = [
  { value: 'strong', label: '主力' },
  { value: 'standard', label: '常规' },
  { value: 'economy', label: '轻量' },
]

export interface TierSectionV2Props {
  readonly view: RuntimeView
  readonly family: RuntimeFamilyItem
  readonly coordinator: CoordinatorApi | undefined
  readonly runtimeApi: RuntimeManagementApi | undefined
  readonly rules: readonly ModelRecommendRuleView[]
  readonly onSaved: (message: string) => void
  readonly onError: (message: string) => void
  readonly onRefreshManagement: () => void
}

export function TierSectionV2({
  view, family, coordinator, runtimeApi, rules, onSaved, onError, onRefreshManagement,
}: TierSectionV2Props) {
  const [open, setOpen] = useState(false)
  const activeAccounts = useMemo(() => family.accounts.filter(a => !a.retired), [family.accounts])
  const [scopeExecId, setScopeExecId] = useState<string>(() => activeAccounts[0]?.executorId ?? family.executors[0]?.executorId ?? family.familyId)
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [selectedModel, setSelectedModel] = useState<string | undefined>()
  const [recMenuOpen, setRecMenuOpen] = useState(false)
  const [saving, setSaving] = useState(false)

  const currentAccount = activeAccounts.find(a => a.executorId === scopeExecId) ?? activeAccounts[0]
  const effectiveExecId = currentAccount?.executorId ?? scopeExecId
  const allModels = useMemo(() => modelsForAccountOf(view, effectiveExecId), [view, effectiveExecId])
  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q.length === 0 ? allModels : allModels.filter(m => m.label.toLowerCase().includes(q) || m.modelId.includes(q))
  }, [allModels, search])

  const pickedModel = filteredModels.find(m => m.modelId === selectedModel) ?? filteredModels[0]
  const canEditTier = family.actions.override_tier.allowed && coordinator !== undefined
  const canEditRec = family.actions.set_model_recommend.allowed && runtimeApi !== undefined
  const recommendable = pickedModel === undefined ? true : isModelRecommendableInView(rules, effectiveExecId, pickedModel.modelId)

  const handleRecommendToggle = async (next: boolean): Promise<void> => {
    if (pickedModel === undefined || runtimeApi === undefined) return
    setSaving(true)
    try {
      const res = await runtimeApi.setModelRecommendable({ executorId: effectiveExecId, modelId: pickedModel.modelId, recommendable: next })
      if ('code' in res && res.ok === false) { onError(res.message); return }
      onRefreshManagement()
      onSaved(next ? `${pickedModel.label} 已恢复参与推荐` : `${pickedModel.label} 已设为仅手动派工（覆盖全部深度）`)
    } catch (error) {
      onError(error instanceof Error ? error.message : '保存推荐设置失败')
    } finally {
      setSaving(false)
    }
  }

  const handleTierChange = async (comboRef: string, tier: ComboTierValue): Promise<void> => {
    if (coordinator === undefined) return
    setSaving(true)
    try {
      const res = await coordinator.overrideTier(comboRef, tier)
      if ('code' in res && res.ok === false) { onError(res.message); return }
      onSaved('已更新组合推荐档次')
    } catch (error) {
      onError(error instanceof Error ? error.message : '保存档次失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section data-rt-tier-section={family.familyId} className="rt2-card">
      <DisclosureRow
        icon={<Tag tone="neutral">{allModels.length} 模型</Tag>}
        title="推荐档次与参与范围"
        open={open}
        expandable
        onToggle={() => { setOpen(v => !v) }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Menu
              open={scopeMenuOpen}
              anchor={
                <Button variant="outline" size="sm" data-rt-tier-scope="" onClick={() => { setScopeMenuOpen(v => !v) }}>
                  作用域：{currentAccount === undefined ? effectiveExecId : accountDisplayLabelOf(currentAccount, activeAccounts)} ▾
                </Button>
              }
              onClose={() => { setScopeMenuOpen(false) }}
              selectedId={effectiveExecId}
              items={activeAccounts.map(acc => ({
                id: acc.executorId,
                label: `${accountDisplayLabelOf(acc, activeAccounts)} · ${acc.executorId}`,
              }))}
              onSelect={id => { setScopeExecId(id); setSelectedModel(undefined); setScopeMenuOpen(false) }}
            />
            <div style={{ minWidth: 220, flex: '1 1 220px' }}>
              <Input
                value={search}
                onChange={e => { setSearch(e.target.value) }}
                placeholder="按模型名称搜索…"
                aria-label="搜索模型"
              />
            </div>
          </div>

          {filteredModels.length === 0 ? (
            <p className="rt2-meta">当前账号作用域下暂无可配置的模型组合。</p>
          ) : (
            <>
              <div className="rt2-model-list" role="listbox" aria-label="模型列表">
                {filteredModels.map(m => {
                  const isRec = isModelRecommendableInView(rules, effectiveExecId, m.modelId)
                  const active = pickedModel?.modelId === m.modelId
                  return (
                    <button
                      key={m.modelId}
                      type="button"
                      className="rt2-pill-btn"
                      data-rt-model-pick={m.modelId}
                      aria-pressed={active}
                      onClick={() => { setSelectedModel(m.modelId) }}
                    >
                      <span>{m.label}</span>
                      {!isRec && <Tag tone="warning">仅手动</Tag>}
                    </button>
                  )
                })}
              </div>

              {pickedModel !== undefined && (
                <div data-rt-selected-model={pickedModel.modelId} style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l1)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{pickedModel.label}</strong>
                      <Tag tone={recommendable ? 'success' : 'warning'}>{recommendable ? '参与推荐' : '仅手动派工'}</Tag>
                    </div>
                    <Menu
                      open={recMenuOpen}
                      anchor={
                        <Button
                          variant="outline"
                          size="sm"
                          data-rt-model-recommend-btn=""
                          disabled={!canEditRec || saving}
                          title={canEditRec ? '按账号 + 模型控制是否参与自动推荐' : (family.actions.set_model_recommend.reason ?? '当前不可修改')}
                          onClick={() => { setRecMenuOpen(v => !v) }}
                        >
                          {recommendable ? '参与推荐 ▾' : '仅手动派工 ▾'}
                        </Button>
                      }
                      onClose={() => { setRecMenuOpen(false) }}
                      selectedId={recommendable ? 'recommend' : 'manual'}
                      items={[
                        { id: 'recommend', label: '参与推荐（默认）' },
                        { id: 'manual', label: '仅手动派工（跨任务覆盖全部深度）' },
                      ]}
                      onSelect={id => { setRecMenuOpen(false); void handleRecommendToggle(id === 'recommend') }}
                    />
                  </div>

                  {pickedModel.combos.map(combo => {
                    const currentTier: ComboTierValue = combo.tier?.value ?? 'standard'
                    return (
                      <div key={combo.comboRef} data-tier-depth-row={combo.comboRef} className="rt2-row">
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 500 }}>{combo.effort ?? '默认深度'}</div>
                          <div className="rt2-muted">
                            来源：{combo.tier?.source === 'user' ? '用户覆盖' : combo.tier?.source === 'auto' ? '协调自动' : '默认'}
                            {combo.tier?.basis === undefined ? '' : ` · ${combo.tier.basis}`}
                          </div>
                        </div>
                        <SegmentedControl
                          id={`tier-${combo.comboRef}`}
                          value={currentTier}
                          options={TIER_OPTIONS}
                          label={`${pickedModel.label} ${combo.effort ?? '默认'} 推荐档次`}
                          disabled={!canEditTier || saving}
                          onChange={val => { void handleTierChange(combo.comboRef, val) }}
                        />
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </DisclosureRow>
    </section>
  )
}
