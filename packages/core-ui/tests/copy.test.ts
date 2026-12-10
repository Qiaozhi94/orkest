/**
 * F003 T026 / T040 — 界面文案唯一入口（copy.ts）：两类置灰文案不得互换、额度三态、窗口名规范化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capable, claimFailureCopyOf, clockText, dispatchFailureReasonOf, FAILURE_COPY, GREYOUT_COPY, memberNameOf, modelChangedCopyOf, momentText, observedCopyOf, quotaOf, windowName } from '../src/client/copy.ts'

const limited = {
  executorId: 'zcode', displayName: 'zcode', online: true,
  capabilities: { stop: false, steer_followup: true },
  capabilityReasons: { stop: '轮次只能跑到自然结束' },
}

test('执行器不支持：「<执行器> 不支持<能力>：<原因>」，原因只取执行器给的；与「暂未开放」不是同一句', () => {
  assert.equal(GREYOUT_COPY.unsupported(limited, 'stop'), 'zcode 不支持停止：轮次只能跑到自然结束')
  assert.equal(GREYOUT_COPY.unsupported(limited, 'approvals'), 'zcode 不支持审批转交：执行器未说明原因')
  assert.equal(GREYOUT_COPY.later(), '暂未开放')
  assert.doesNotMatch(GREYOUT_COPY.unsupported(limited, 'queue_followup'), /暂未开放/)
})

test('能力位只认显式 true：未加载 / 未探测不当可用', () => {
  assert.equal(capable(limited, 'steer_followup'), true)
  assert.equal(capable(limited, 'stop'), false)
  assert.equal(capable(limited, 'resume'), false)
  assert.equal(capable(undefined, 'stop'), false)
})

test('额度三态：离线 + 原因 / 读不出 — + 口径 / 窗口列表（打满标出）；无窗口 = ∞', () => {
  const now = new Date(2026, 8, 24, 10, 0).getTime()
  assert.deepEqual(quotaOf({ ...limited, online: false, reason: '未登录' }, now), { state: 'offline', text: '离线 · 未登录', title: '未登录' })
  assert.deepEqual(quotaOf({ ...limited, rateLimitsNote: '没有只读接口' }, now), { state: 'unknown', text: '—', title: '额度读不出：没有只读接口' })
  const q = quotaOf({ ...limited, rateLimits: [
    { label: '5h', usedPercent: 100, resetsAt: new Date(2026, 8, 24, 15, 0).getTime() },
    { label: 'weekly(7d)', usedPercent: 23, resetsAt: new Date(2026, 8, 26, 9, 0).getTime() },
  ] }, now)
  assert.equal(q.state, 'readable')
  assert.equal(q.text, '5H:100%(15:00) 7D:23%(9/26 09:00)')
  assert.equal(q.state === 'readable' && q.exhausted, true)
  assert.equal(quotaOf({ ...limited, rateLimits: [] }, now).text, '∞')
  assert.equal(quotaOf(undefined, now).state, 'offline')
})

test('窗口名规范缩写：5H / 7D / 1D；认不出的原样大写', () => {
  assert.deepEqual(['5h', 'five_hour', 'weekly(7d)', 'seven_day', 'daily(24h)', '90min', 'x'].map(windowName), ['5H', '5H', '7D', '7D', '1D', '90M', 'X'])
})

test('名字 = 模型 + 深度，不带 adapter 前缀', () => {
  assert.equal(memberNameOf({ executor_id: 'codex', model: 'gpt-5.6', effort: 'high', combo_label: 'Codex · gpt-5.6 · high' }), 'gpt-5.6 high')
  assert.equal(memberNameOf({ executor_id: 'codex', model: 'gpt-5.6' }), 'gpt-5.6')
})

test('界面文案不出内部编号（F006 硬规则）：执行器原因里带 F0nn / R-0nn / ADR 号的括注与破折号尾注去掉，事实保留', () => {
  const claude = {
    displayName: 'Claude Code',
    capabilityReasons: {
      queue_followup: 'CLI 无排队方法：运行中写 stdin 是同一轮内注入（引导语义），不是排队；排队追加的正确落点在 Dispatch（ADR-0009 §5）',
      steer_followup: '运行中写 stdin 的 user 帧：CLI 在工具边界把它注入当前轮——F001 T016 实测',
      stop: '停止当前轮（R-001 §6.2 实测，0.154.0 协议）',
    },
  }
  const q = GREYOUT_COPY.unsupported(claude, 'queue_followup')
  assert.equal(q, 'Claude Code 不支持排队追加：CLI 无排队方法：运行中写 stdin 是同一轮内注入（引导语义），不是排队；排队追加的正确落点在 Dispatch')
  assert.equal(GREYOUT_COPY.unsupported(claude, 'steer_followup'), 'Claude Code 不支持引导追加：运行中写 stdin 的 user 帧：CLI 在工具边界把它注入当前轮')
  assert.equal(GREYOUT_COPY.unsupported(claude, 'stop'), 'Claude Code 不支持停止：停止当前轮')
  for (const cap of ['queue_followup', 'steer_followup', 'stop']) assert.doesNotMatch(GREYOUT_COPY.unsupported(claude, cap), /F0\d{2}|R-0\d{2}|ADR/)
})

test('F007 UX-001：OpenCode 的置灰文案套同一模板（排队）', () => {
  const opencode = { executorId: 'opencode', displayName: 'OpenCode', online: true, capabilities: { queue_followup: false }, capabilityReasons: { queue_followup: 'ACP 没有排队方法：运行中再发 session/prompt 是同一轮内的引导' } }
  assert.equal(GREYOUT_COPY.unsupported(opencode, 'queue_followup'), 'OpenCode 不支持排队追加：ACP 没有排队方法：运行中再发 session/prompt 是同一轮内的引导')
  assert.doesNotMatch(GREYOUT_COPY.unsupported(opencode, 'queue_followup'), /暂未开放/)
})

test('BUG-20260927004：时刻带秒；额度重置时刻（窗口复位、not_before 排期）保持 HH:MM（F033 Q-005）', () => {
  const iso = new Date(2026, 8, 27, 23, 2, 55).toISOString()
  assert.equal(clockText(iso), '23:02:55')
  assert.equal(momentText(iso, new Date(2026, 8, 27, 9, 0)), '23:02')
  assert.equal(momentText(iso, new Date(2026, 8, 26, 9, 0)), '9月27日 23:02')
})

test('F033-CODE-019：执行器状态未知（探测没拿到结论）→ 额度行写「状态未知」，不写「离线」', () => {
  const exec = { executorId: 'codex', displayName: 'Codex', online: false, stateUnknown: true as const, reason: '状态未知：探测超时（20000ms）', capabilities: {}, capabilityReasons: {} }
  assert.deepEqual(quotaOf(exec), { state: 'unknown', text: '状态未知', title: '状态未知：探测超时（20000ms）' })
  assert.equal(quotaOf({ ...exec, stateUnknown: undefined } as never).state, 'offline', '确定性离线照旧')
})

test('F035 FR-007：被 dsh 归档停止的执行显示「被 dsh 归档停止」，其余停止仍是「已停止」', () => {
  assert.equal(observedCopyOf({ observed_state: 'stopped', stop_cause: 'dsh_archive' }), '被 dsh 归档停止')
  assert.equal(observedCopyOf({ observed_state: 'stopped' }), '已停止')
  assert.equal(observedCopyOf({ observed_state: 'completed', stop_cause: 'dsh_archive' }), '已完成', '原因只在停止态生效')
  assert.equal(observedCopyOf({ observed_state: 'mystery' }), 'mystery')
})

test('F036 FR-002：会话未接管提示写明未接管、原因与后果；原因里的内部编号括注不上界面', () => {
  assert.equal(claimFailureCopyOf('write ownership conflict on "ses_1"（F036 T006 实测）'),
    '会话未接管：write ownership conflict on "ses_1"；续派时会再尝试接管，取不到会换新会话')
})

test('F008 FR-009：本轮模型与会话开始时不同才注明（只显示模型段）；任一缺省或相同不注明', () => {
  assert.equal(modelChangedCopyOf('zcode', { kind: 'complete', model: 'bigmodel/glm-4.7', sessionModel: 'bigmodel/glm-5.2' }), 'zcode 本轮使用 glm-4.7（与会话开始时不同）')
  assert.equal(modelChangedCopyOf('zcode', { kind: 'complete', model: 'bigmodel/glm-5.2', sessionModel: 'bigmodel/glm-5.2' }), undefined)
  // F008-CODE-001：旧版本跨实例接管写下的 unknown 是占位，不算换了模型。
  assert.equal(modelChangedCopyOf('Claude Code', { kind: 'complete', model: 'unknown', sessionModel: 'claude-opus-4-1' }), undefined)
  assert.equal(modelChangedCopyOf('Claude Code', { kind: 'complete', model: 'claude-opus-4-1', sessionModel: 'unknown' }), undefined)
  assert.equal(modelChangedCopyOf('zcode', { kind: 'failed', model: 'bigmodel/glm-4.7' }), undefined)
  assert.equal(modelChangedCopyOf('zcode', { kind: 'in_progress' }), undefined)
})

test('F008 FR-007（F008-DOC-038）：「会话未接管」按执行器生效 resume 选文案——false 写「续派会换新会话」，true / 未知沿用 F036 原文', () => {
  assert.match(claimFailureCopyOf('写所有权冲突', false), /^会话未接管：写所有权冲突；续派会换新会话$/u)
  assert.match(claimFailureCopyOf('写所有权冲突', true), /续派时会再尝试接管，取不到会换新会话/u)
  assert.equal(claimFailureCopyOf('写所有权冲突'), claimFailureCopyOf('写所有权冲突', true))
})

test('BUG-20261009001：派工失败原因——码的通用文案后接执行器原文（过滤内部编号），没有原文只显示码文案', () => {
  assert.equal(dispatchFailureReasonOf('unsupported', 'zcode 当前默认模型 GLM 没有深度 max（可选：low、high）'), `${FAILURE_COPY.unsupported}：zcode 当前默认模型 GLM 没有深度 max（可选：low、high）`)
  assert.equal(dispatchFailureReasonOf('unsupported', undefined), FAILURE_COPY.unsupported)
  assert.equal(dispatchFailureReasonOf('unsupported', '不支持（F008 T009 实测）'), `${FAILURE_COPY.unsupported}：不支持`)
  assert.equal(dispatchFailureReasonOf(undefined, undefined), undefined)
  assert.equal(dispatchFailureReasonOf('unsupported', FAILURE_COPY.unsupported), FAILURE_COPY.unsupported, '原文与码文案相同只显示一份')
})

test('F008 FR-006：waiting_input 在观测态与任务列表两张文案表里都有（表是 Record<string,string>，缺键会原样显示内部码）', async () => {
  const { OBSERVED_COPY, TASK_STATUS_COPY } = await import('../src/client/copy.ts')
  assert.equal(OBSERVED_COPY['waiting_input'], '等你回答')
  assert.equal(TASK_STATUS_COPY['waiting_input'], '等你回答')
  assert.equal(observedCopyOf({ observed_state: 'waiting_input' }), '等你回答')
  // 两张表覆盖 Core 的全部观测态 / 任务列表状态（防下一个新状态再漏）。
  const { OBSERVED_STATES } = await import('@qiaozhi/orkest-core-domain')
  for (const s of OBSERVED_STATES) assert.ok(OBSERVED_COPY[s] !== undefined, `OBSERVED_COPY 缺 ${s}`)
  for (const s of ['waiting_approval', 'waiting_input', 'unknown', 'failed', 'running', 'completed', 'not_dispatched']) assert.ok(TASK_STATUS_COPY[s] !== undefined, `TASK_STATUS_COPY 缺 ${s}`)
})

// ---------------------------------------------------------------- F037：交付结果不明不得被说成「未交付」

const NOT_DELIVERED_WORDS = ['未交付', '没有交给执行器', '还没有交给', '执行器没有收到']

test('F037 AC-007：失败行文案——delivery_unknown 有专用说法，且不含「未交付 / 没有交给执行器」', () => {
  assert.equal(FAILURE_COPY.delivery_unknown, '交付结果不明：重启时读不出成员会话日志，成员可能已收到并执行——先看工作区再决定是否重派')
  for (const w of NOT_DELIVERED_WORDS) assert.ok(!FAILURE_COPY.delivery_unknown!.includes(w), w)
})

test('F037 AC-007：「这次给了它什么」——结果不明给专用文案；其余失败码保持「未交付」原文案', async () => {
  const { contextGivenUndeliveredText } = await import('../src/client/copy.ts') as unknown as {
    contextGivenUndeliveredText(d: { state: string; failure_code?: string }): string
  }
  const unknown = contextGivenUndeliveredText({ state: 'failed', failure_code: 'delivery_unknown' })
  assert.equal(unknown, '这次给了它什么：交付结果不明——无法确认执行器是否收到了这次的上下文')
  for (const w of NOT_DELIVERED_WORDS) assert.ok(!unknown.includes(w), w)
  assert.equal(contextGivenUndeliveredText({ state: 'failed', failure_code: 'start_interrupted' }),
    `这次给了它什么：未交付——${FAILURE_COPY.start_interrupted}，执行器没有收到任何上下文`)
  assert.equal(contextGivenUndeliveredText({ state: 'failed' }), '这次给了它什么：未交付——原因未知，执行器没有收到任何上下文')
})

test('F012 DR-007：workspace_unavailable 有用户文案，详情（路径）跟在后面', () => {
  assert.equal(dispatchFailureReasonOf('workspace_unavailable', undefined), '项目主目录不可用，没有交给执行器')
  assert.equal(dispatchFailureReasonOf('workspace_unavailable', '/work/orkest'), '项目主目录不可用，没有交给执行器：/work/orkest')
})
