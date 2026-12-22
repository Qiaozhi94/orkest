/**
 * F055（FR-007 / AC-008 / DR-001；F055-DOC-014）：模型级「参与推荐 / 仅手动派工」规则服务。
 *
 * - 键为 `executorId + configId? + normalizedModelId`，一次设置覆盖该账号下该模型的全部思考深度，跨任务跨重启生效；
 * - 独立于 `combo_tiers`，恢复参与推荐时沿用此前保存的各深度档次；
 * - CLI 默认模型别名（`CLI_DEFAULT_MODEL = 'default'`）只有当当前账号能明确解析到规范模型且该模型允许推荐时才参与推荐；
 * - 仅影响成员建议、协调推荐、推荐确认与排期复验，不影响用户手动 `@` 派工、人工续派与已交付执行。
 */

import { CLI_DEFAULT_MODEL, modelRecommendRuleIdOf, normalizeRecommendModelId, parseComboRef } from '@qiaozhi/orkest-contracts'
import type { ModelRecommendRuleView } from '@qiaozhi/orkest-contracts'
import type { CoreStore, ModelRecommendRuleRecord } from '@qiaozhi/orkest-core-storage'

import type { ComboFact } from './dispatch-types.ts'

export interface SetModelRecommendInput {
  readonly executorId: string
  readonly configId?: string
  readonly modelId: string
  readonly recommendable: boolean
}

export interface ModelRecommendServiceDeps {
  readonly store: CoreStore
  readonly now: () => string
}

export interface ModelRecommendService {
  list(): readonly ModelRecommendRuleView[]
  set(input: SetModelRecommendInput): Promise<ModelRecommendRuleView>
  isModelRecommendable(executorId: string, modelId: string, configId?: string): boolean
  isComboRecommendable(comboRef: string, resolvedDefaultModel?: string): boolean
  filterFacts(facts: readonly ComboFact[]): readonly ComboFact[]
}

const RESOLVED_DEFAULT_LABEL_RE = /当前默认模型：([^·（()]+)/u

/** 从 ComboFact 解析 CLI 默认别名对应的规范模型名；未解析出真实模型时返回 undefined。 */
export function resolvedDefaultModelOfFact(fact: ComboFact | undefined): string | undefined {
  if (fact === undefined) return undefined
  if (fact.model !== undefined && fact.model !== CLI_DEFAULT_MODEL && fact.model.trim().length > 0) {
    return fact.model.trim()
  }
  const match = RESOLVED_DEFAULT_LABEL_RE.exec(fact.label ?? '')
  const fromLabel = match?.[1]?.trim()
  return fromLabel !== undefined && fromLabel.length > 0 ? fromLabel : undefined
}

/** F055-CODE-011：交付写 handing_off 前在队列内复验推荐目标模型规则与统一准入。 */
export function deliveryPrecheckRejectionOf(
  deps: { readonly store: CoreStore; readonly now: () => string; readonly admission?: { checkSync(executorId: string): { readonly allowed: boolean; readonly reason?: string } } },
  d: { readonly origin?: string; readonly combo_snapshot: { readonly combo_ref?: string; readonly combo_label?: string; readonly cli_default_model?: string; readonly executor_id?: string } },
): string | undefined {
  const isRec = d.origin === 'coordinator_recommended' || d.origin === 'member_recommended' || d.origin === 'system_recommended'
  if (isRec && d.combo_snapshot.combo_ref !== undefined) {
    const resolved = d.combo_snapshot.cli_default_model ?? resolvedDefaultModelOfFact({ comboRef: d.combo_snapshot.combo_ref, label: d.combo_snapshot.combo_label ?? '', available: true, rateLimits: false })
    if (!createModelRecommendService({ store: deps.store, now: deps.now }).isComboRecommendable(d.combo_snapshot.combo_ref, resolved)) {
      return 'model_manual_only: 该模型已设为仅手动派工'
    }
  }
  const syncAdm = deps.admission?.checkSync(d.combo_snapshot.executor_id ?? '')
  return syncAdm !== undefined && !syncAdm.allowed ? (syncAdm.reason ?? '当前执行器不可派工') : undefined
}

export function createModelRecommendService(deps: ModelRecommendServiceDeps): ModelRecommendService {
  const toView = (r: ModelRecommendRuleRecord): ModelRecommendRuleView => ({
    ruleId: r.rule_id,
    executorId: r.executor_id,
    ...(r.config_id === undefined ? {} : { configId: r.config_id }),
    modelId: r.model_id,
    recommendable: r.recommendable,
    updatedAt: r.updated_at,
  })

  const list = (): readonly ModelRecommendRuleView[] => deps.store.list('model_recommend_rules').map(toView)

  const set = async (input: SetModelRecommendInput): Promise<ModelRecommendRuleView> => {
    const executorId = input.executorId.trim()
    const modelId = normalizeRecommendModelId(input.modelId)
    const configId = input.configId?.trim() || undefined
    if (executorId.length === 0 || modelId.length === 0) {
      throw new Error('执行器身份与模型标识不能为空')
    }
    const ruleId = modelRecommendRuleIdOf(executorId, modelId, configId)
    const record: ModelRecommendRuleRecord = {
      rule_id: ruleId,
      executor_id: executorId,
      ...(configId === undefined ? {} : { config_id: configId }),
      model_id: modelId,
      recommendable: input.recommendable,
      updated_at: deps.now(),
    }
    await deps.store.put('model_recommend_rules', record)
    return toView(record)
  }

  const isModelRecommendable = (executorId: string, modelId: string, configId?: string): boolean => {
    const norm = normalizeRecommendModelId(modelId)
    if (norm.length === 0) return false
    if (configId !== undefined && configId.trim().length > 0) {
      const exact = deps.store.get('model_recommend_rules', modelRecommendRuleIdOf(executorId, norm, configId))
      if (exact !== undefined) return exact.recommendable
    }
    const generic = deps.store.get('model_recommend_rules', modelRecommendRuleIdOf(executorId, norm))
    if (generic !== undefined) return generic.recommendable
    return true
  }

  const isComboRecommendable = (comboRef: string, resolvedDefaultModel?: string): boolean => {
    const parsed = parseComboRef(comboRef)
    if (parsed === undefined) return true
    if (parsed.model === CLI_DEFAULT_MODEL) {
      if (resolvedDefaultModel === undefined || resolvedDefaultModel.trim().length === 0) return false
      return isModelRecommendable(parsed.executorId, resolvedDefaultModel, parsed.configId)
    }
    return isModelRecommendable(parsed.executorId, parsed.model, parsed.configId)
  }

  const filterFacts = (facts: readonly ComboFact[]): readonly ComboFact[] =>
    facts.filter(fact => {
      const parsed = parseComboRef(fact.comboRef)
      const resolvedModel = parsed?.model === CLI_DEFAULT_MODEL ? resolvedDefaultModelOfFact(fact) : undefined
      return isComboRecommendable(fact.comboRef, resolvedModel)
    })

  return { list, set, isModelRecommendable, isComboRecommendable, filterFacts }
}
