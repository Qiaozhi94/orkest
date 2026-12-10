/**
 * 派工入口清单（F011 #40 作用域闸与 F052 严格档入口闸共用同一张表）。自 `scope-gate-entries.test.ts` 移出（F052 T034）：
 * `tier-gate-entries.test.ts` 断言两张表的入口逐一相同——新增派工入口时两处闸都要登记，漏一个当场红。
 */
import assert from 'node:assert/strict'

/** F011 design §5「调用它的入口」：[文件, 函数名, 至少调用次数, 闸函数]。新增派工入口须登记并调用闸（缺省 scopeWritable）。 */
export const SCOPE_GATE_ENTRIES: readonly (readonly [string, string, number, string?])[] = [
  ['send.ts', 'sendInQueue', 1],
  ['session-rotation.ts', 'rotateInQueue', 1], // F014-CODE-009
  ['confirm-by-send.ts', 'confirmBySend', 1],
  ['recommendation.ts', 'startProposed', 1],
  ['recommendation.ts', 'proposeRecommendation', 1],
  ['recommendation.ts', 'recordScheduleCheck', 1],
  ['coordinator-call.ts', 'runCoordinatorCall', 1],
  ['coordinator.ts', 'askCoordinator', 1],
  ['delivery.ts', 'deliver', 2],
  // F011 T017：新会话（任务内查任务作用域的闸与持久状态）
  ['room-lifecycle.ts', 'startRoom', 1, 'taskWritable('],
]

/**
 * F052 FR-011 / design §4「严格档拒绝点」第 2、3 条：每个派工入口按什么判「目标执行器不支持作用域当前审批档」。
 * `gate` = 该函数体里必须出现的闸调用；`via` = 该入口经另一个登记了的入口判（函数体里必须调用它）。
 * 键必须与 {@link SCOPE_GATE_ENTRIES} 逐一相同（`tier-gate-entries.test.ts`）。
 */
export const TIER_GATE_ENTRIES: Readonly<Record<string, { readonly gate: string } | { readonly via: string; readonly call: string }>> = {
  'send.ts sendInQueue': { gate: 'tierGate(' },
  'session-rotation.ts rotateInQueue': { gate: 'tierGate(' },
  'confirm-by-send.ts confirmBySend': { gate: 'tierGate(' },
  'recommendation.ts startProposed': { gate: 'tierGate(' },
  'recommendation.ts proposeRecommendation': { gate: 'tierGate(' },
  // 排期到点检查：不支持即不落检查结果（不催用户确认一条注定被拒的推荐）。
  'recommendation.ts recordScheduleCheck': { gate: 'tierDenialOf(' },
  // 协调调用：候选组合按作用域档位判可选性（不支持的判为不可用，选了即 invalid_recommendation）。
  'coordinator-call.ts runCoordinatorCall': { gate: 'tierGatedFacts(' },
  // 用户请协调者：经 #run → runCoordinatorCall（同一个判定）。
  'coordinator.ts askCoordinator': { via: 'coordinator-call.ts runCoordinatorCall', call: 'this.#run(' },
  // 交付前段：所有入口的最后一道（按本次冻结的档）。
  'delivery.ts deliver': { gate: 'tierDenialOf(' },
  // 新会话：按将要写进新记录的档（任务档或独立会话档）。
  'room-lifecycle.ts startRoom': { gate: 'tierGate?.(' },
}

/** 取函数体：从声明处的第一个 `{` 起按括号配平。 */
export function bodyOf(source: string, name: string): string {
  const at = source.search(new RegExp(`(function|async)\\s+${name}\\s*\\(`, 'u'))
  assert.ok(at >= 0, `找不到 ${name}`)
  // 参数里可能有对象类型：以签名结束的 `): <返回类型> {` + 换行定位函数体起点
  const sig = source.slice(at).search(/\)\s*(:[^{]*)?\{\s*\n/u)
  const i = at + sig + source.slice(at + sig).indexOf('{')
  let depth = 0
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++
    if (source[j] === '}') { depth--; if (depth === 0) return source.slice(i, j + 1) }
  }
  return source.slice(i)
}
