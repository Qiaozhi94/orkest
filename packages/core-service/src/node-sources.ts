/**
 * F016 T015 — 行为组合节点追加的必需来源（design §5「命令清单装配」、§5「验证」组合定义表）。
 *
 * - `plan`（「验证实现」节点）= 同一实例在「验证设计」节点最近一次已结算派工的回答；
 * - `command_plan`（执行）= 同一验证实例内（验证设计 / 验证实现节点）最后一条带收下的 `commands` 的建议。
 * 定位只读持久记录；结果作为装配候选，渲染与 `context_refs` 先入 intent 走既有交付路径（#12）。
 */
import { comboDefOfVersion } from '@qiaozhi/orkest-core-domain'
import type { ContextRole, Dispatch } from '@qiaozhi/orkest-core-domain'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

type Reader = Pick<CoreStore, 'get' | 'list'>

/** 命令清单来自这两个节点（design / impl 的成员给出 commands）。 */
const PLAN_NODES: ReadonlySet<string> = new Set(['design', 'impl'])

export interface NodeSources {
  readonly node_required?: readonly ContextRole[]
  readonly node_sources?: { readonly plan?: string; readonly command_plan?: string }
}

export function nodeSourcesOf(store: Reader, d: Dispatch): NodeSources {
  const def = comboDefOfVersion(d.behavior_combo_def_version)
  const node = def?.nodes.find(n => n.id === d.behavior_node_id)
  const instance = d.behavior_combo_instance_id
  if (node === undefined || instance === undefined) return {}
  const members = store.list('dispatches').filter(x => x.behavior_combo_instance_id === instance && x.dispatch_id !== d.dispatch_id)
  const sources: { plan?: string; command_plan?: string } = {}
  if (node.requiredRoles?.includes('plan') === true) {
    const design = members.filter(x => x.behavior_node_id === 'design' && x.state === 'settled').sort((a, b) => (a.settled_at ?? '').localeCompare(b.settled_at ?? '')).at(-1)
    if (design !== undefined) sources.plan = design.dispatch_id
  }
  if (node.behavior === 'execute') {
    const ids = new Set(members.filter(x => PLAN_NODES.has(x.behavior_node_id ?? '')).map(x => x.dispatch_id))
    const latest = store.list('handoff_suggestions')
      .filter(s => ids.has(s.dispatch_id) && (s.evidence?.accepted.commands?.length ?? 0) > 0)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.call_seq - b.call_seq).at(-1)
    if (latest !== undefined) sources.command_plan = latest.id
  }
  return { ...(node.requiredRoles === undefined ? {} : { node_required: node.requiredRoles }), ...(Object.keys(sources).length === 0 ? {} : { node_sources: sources }) }
}

/** 命令清单的正文：逐条编号、命令原样，用途写在括号里。 */
export function commandPlanText(store: Reader, suggestionId: string): string {
  const commands = store.get('handoff_suggestions', suggestionId)?.evidence?.accepted.commands ?? []
  return commands.map((c, i) => `${String(i + 1)}. ${c.command}${c.purpose === undefined ? '' : `（${c.purpose}）`}`).join('\n')
}
