/**
 * F014 T024（spec FR-005 / AC-004）——能力位置灰文案的唯一来源：运行时能力位表、输入框停止键、成员卡审批说明、引导追加被拒的提示都从这里取原因，逐字一致。
 * 放在 contracts：引导被拒的句子由 Core 写、其余由浏览器写，两边都要用它。
 */

export const CAP_LABELS: Readonly<Record<string, string>> = {
  resume: '续接', stream_events: '流式事件', approvals: '审批转交', approvals_active: '本机启用审批',
  per_turn_model: '逐轮换模型', per_turn_effort: '逐轮换深度', structured_output: '结构化输出',
  queue_followup: '排队追加', steer_followup: '引导追加', stop: '停止', rate_limits: '额度读取',
}

/** 内部编号（Feature / 调研 / ADR）：属于文档，不得出现在界面文案里（F006 基线稿硬规则）。 */
const INTERNAL_ID = /F0\d{2}|R-0\d{2}|ADR-?\d{4}/

/**
 * 执行器原因的界面版：去掉带内部编号的括注（「（F001 T016 实测）」）与破折号尾注（「——F001 T016 实测」），
 * 事实本身原样保留。执行器给的原因同时是开发证据，源头保留编号；只在界面入口过滤。
 */
export function publicReason(reason: string): string {
  return reason
    .replace(/^声明 (?:true|false)，探测 (?:true|false)（以探测为准）：/u, '') // F014：合并时拼的前缀是内部字段写法（UX-003）；不一致由能力位表单列一行
    .replace(/[（(][^（）()]*[）)]/g, part => (INTERNAL_ID.test(part) ? '' : part))
    .replace(/\s*——[^——]*$/, tail => (INTERNAL_ID.test(tail) ? '' : tail))
    .trim()
}

/** 原因缺省时的兜底（执行器没给原因也不留空，但不替它编理由）。 */
export const NO_CAPABILITY_REASON = '执行器未说明原因'

/** 某位的原因（界面版）。全站引用能力位原因都经它。 */
export function capabilityReasonOf(reasons: Readonly<Record<string, string>>, cap: string): string {
  return publicReason(reasons[cap] ?? NO_CAPABILITY_REASON)
}

/** 「<执行器> 不支持<能力>：<原因>」。 */
export function unsupportedCopyOf(displayName: string, reasons: Readonly<Record<string, string>>, cap: string): string {
  return `${displayName} 不支持${CAP_LABELS[cap] ?? cap}：${capabilityReasonOf(reasons, cap)}`
}
