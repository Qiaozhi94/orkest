/**
 * F018 T029 — 审批卡上 Orkest 的部分（spec FR-005 / UX-002 / AC-003；基线稿 VS-15/orkest-options、VS-15/strict）：
 * 来问原因文案、三个选项的显隐、「记住」候选下拉、可信 cwd、应答结果提示（repeated / 副作用已生效而回送失败）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ApprovalCardInfo } from '@qiaozhi/orkest-core-service/types'

import {
  answerOutcomeOf, askReasonKindOf, askReasonText, orkestOptionsOf, callCwdOf, autoAllowLineOf, cardInfoNextOf, rememberChoicesOf, subjectSummaryOf, subjectTargetOf, tierLabel,
} from '../src/client/approval-card-model.ts'

const bashSubject = { tool: 'Bash', call_id: 'c1', command: 'git push origin HEAD:feat/x', cwd: '/repo', cwd_source: 'reported' as const }

function info(over: Partial<ApprovalCardInfo> = {}): ApprovalCardInfo {
  return {
    ok: true, askReason: 'no_rule', subject: bashSubject, rememberCandidates: [{ tool: 'Bash', pattern: 'git push *' }],
    tier: 'standard', hideGrantDispatch: false, hideUpgrade: false, ...over,
  }
}

test('来问原因：四类文案——红线命中 · 红线名 / 规则未命中 / 摘要缺失或目标无法确定 / CLI 要求', () => {
  assert.equal(askReasonText('red_line', { id: 'force_push', label: '强推远端' }), '红线命中 · 强推远端')
  assert.equal(askReasonText('red_line', { id: 'gone' }), '红线命中 · gone', '红线已被删掉时退回 id')
  assert.equal(askReasonText('no_rule'), '规则未命中')
  for (const r of ['missing_subject', 'unparseable', 'target_unknown']) assert.equal(askReasonText(r), '摘要缺失或目标无法确定', r)
  assert.equal(askReasonText('strict'), 'CLI 要求')
  assert.equal(askReasonText('unknown'), 'CLI 要求')
  assert.deepEqual(['red_line', 'no_rule', 'unparseable', 'strict'].map(askReasonKindOf), ['red_line', 'rule_miss', 'subject_missing', 'cli_required'])
})

test('标准档 · 规则未命中：三个 Orkest 选项都在，「记住」带候选前缀，没有严格档 / 红线注记', () => {
  const o = orkestOptionsOf(info())
  assert.deepEqual([o.remember.map(c => c.label), o.grant, o.upgrade], [['Bash(git push *)'], true, true])
  assert.equal(o.rememberUnavailable, undefined)
  assert.equal(o.strictNote, undefined)
  assert.equal(o.redLineNote, undefined)
  assert.equal(tierLabel(o.tier), '标准档')
})

test('严格档：不给「总是允许（本次派工）」，「记住」照给并注明只在标准档的任务里生效', () => {
  const o = orkestOptionsOf(info({ tier: 'strict', askReason: 'strict', hideGrantDispatch: true }))
  assert.equal(o.grant, false)
  assert.equal(o.remember.length, 1)
  assert.match(o.strictNote ?? '', /只在标准档的任务里生效/)
})

test('红线卡 / 摘要缺失卡：不给「切到自动档」（以服务端 hideUpgrade 为准）；红线卡写明任何档下都要亲自应答', () => {
  const red = orkestOptionsOf(info({ askReason: 'red_line', redLineId: 'force_push', redLineLabel: '强推远端', hideUpgrade: true }))
  assert.deepEqual([red.upgrade, red.grant], [false, true])
  assert.match(red.redLineNote ?? '', /任何档下都要你亲自应答/)
  const missing = orkestOptionsOf(info({ askReason: 'missing_subject', rememberCandidates: [], hideUpgrade: true, subject: undefined } as Partial<ApprovalCardInfo>))
  assert.equal(missing.upgrade, false)
  assert.deepEqual(missing.remember, [])
  assert.equal(missing.rememberUnavailable, '调用摘要缺失：没有可记住的规则')
})

test('「记住」候选：单条一项；复合命令先给「全部 N 段」（逐段都记住），再逐段单列', () => {
  assert.deepEqual(rememberChoicesOf([]), [])
  const one = rememberChoicesOf([{ tool: 'Write', pattern: 'docs/research/**' }])
  assert.deepEqual(one.map(c => [c.label, c.rules.length]), [['Write(docs/research/**)', 1]])
  const two = rememberChoicesOf([{ tool: 'Bash', pattern: 'npm test *' }, { tool: 'Bash', pattern: 'git push *' }])
  assert.deepEqual(two.map(c => c.label), ['全部 2 段：Bash(npm test *) + Bash(git push *)', 'Bash(npm test *)', 'Bash(git push *)'])
  assert.equal(two[0]?.rules.length, 2)
})

test('调用目录：只显示可信来源的 cwd；ACP（cwd_source = unknown）不显示', () => {
  assert.equal(callCwdOf(bashSubject), '/repo')
  assert.equal(callCwdOf({ tool: 'bash', command: 'ls', cwd_source: 'unknown' }), undefined)
  assert.equal(callCwdOf({ tool: 'bash', command: 'ls', cwd: '/session', cwd_source: 'unknown' }), undefined)
  assert.equal(callCwdOf(undefined), undefined)
  assert.equal(subjectTargetOf(bashSubject), 'Bash git push origin HEAD:feat/x')
  assert.equal(subjectTargetOf(undefined), '（调用摘要缺失）')
  assert.equal(subjectTargetOf({ tool: 'Edit', paths: ['/repo/a.ts'], cwd_source: 'unknown' }), 'Edit /repo/a.ts')
})

test('应答结果：repeated → 标为第一次的决定并提示「该请求已被应答，本次选择未生效」', () => {
  const o = answerOutcomeOf({ kind: 'upgrade_task_to_auto' }, { ok: true, operationId: 'op', decision: 'deny', repeated: true })
  assert.deepEqual(o, { decision: 'deny', note: '该请求已被应答，本次选择未生效' })
})

test('应答结果：本次生效——记住 / 授权 / 升档各有提示，严格档的记住注明只在标准档生效；单次无提示', () => {
  const ok = { ok: true as const, operationId: 'op', decision: 'allow' as const, repeated: false }
  assert.deepEqual(answerOutcomeOf({ kind: 'once' }, ok), { decision: 'allow' })
  assert.match(answerOutcomeOf({ kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] }, ok).note ?? '', /^已记住 Bash\(npm test \*\)（本项目）：之后同类调用在标准档自动放行$/u)
  assert.match(answerOutcomeOf({ kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] }, ok, 'strict').note ?? '', /只在标准档的任务里生效/)
  assert.match(answerOutcomeOf({ kind: 'grant_dispatch' }, ok).note ?? '', /本次派工总是允许/)
  assert.match(answerOutcomeOf({ kind: 'upgrade_task_to_auto' }, ok).note ?? '', /本任务已切到自动档/)
})

test('应答结果：回送失败但规则 / 升档已写下 → 「规则 / 升档已生效，本次应答未送达」；其余拒绝 → 「应答未送达：<原因>」', () => {
  const kept = answerOutcomeOf({ kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] },
    { ok: false, code: 'approval_rejected', message: 'codex 未接受这次审批应答（规则 / 升档已生效，本次应答未送达）：连接断开' })
  assert.deepEqual([kept.decision, kept.error], [undefined, '规则 / 升档已生效，本次应答未送达'])
  assert.match(kept.errorDetail ?? '', /连接断开/)
  // 之前那次已失败的重复点击：本次没有执行任何选择，不能说规则已生效
  const repeatedFail = answerOutcomeOf({ kind: 'remember', rules: [{ tool: 'Bash', pattern: 'npm test *' }] }, { ok: false, code: 'approval_rejected', message: 'codex 未接受这次审批应答：protocol' })
  assert.equal(repeatedFail.error, '应答未送达：codex 未接受这次审批应答：protocol')
  assert.equal(answerOutcomeOf({ kind: 'once' }, { ok: false, code: 'approval_not_pending', message: '该请求已过期或已被应答' }).error, '应答未送达：该请求已过期或已被应答')
})

test('F018-CODE-009：卡片信息被拒后——有应答记录才收卡；Core 还没登记就先密后疏一直核对（不因次数用尽收卡）；其它拒绝写读不到', () => {
  assert.deepEqual(cardInfoNextOf('approval_settled', 0), { kind: 'gone' })
  assert.deepEqual(cardInfoNextOf('approval_not_pending', 0), { kind: 'retry', delayMs: 500, checking: false })
  for (const attempt of [6, 7, 50]) assert.deepEqual(cardInfoNextOf('approval_not_pending', attempt), { kind: 'retry', delayMs: 3000, checking: true }, String(attempt))
  assert.deepEqual(cardInfoNextOf('execution_unknown', 0), { kind: 'unavailable' })
})

test('BUG-20261007003：卡片正文先用 Core 归一化摘要——命令 / 路径（多条换行）/ 域名；都没有时交回执行器原始详情', () => {
  assert.equal(subjectSummaryOf({ tool: 'commandExecution', command: 'rm -f /tmp/victim', cwd: '/repo', cwd_source: 'reported' }), 'rm -f /tmp/victim')
  assert.equal(subjectSummaryOf({ tool: 'Edit', paths: ['/a', '/b'], cwd_source: 'unknown' }), '/a\n/b')
  assert.equal(subjectSummaryOf({ tool: 'WebFetch', domain: 'example.com', cwd_source: 'unknown' }), 'example.com')
  assert.equal(subjectSummaryOf({ tool: 'Bash', cwd_source: 'unknown' }), undefined)
  assert.equal(subjectSummaryOf(undefined), undefined)
})

test('BUG-20261007002：Core 自动应答只记一行「放行 · 依据：…」——自动档、规则带规则文本、本次派工授权；人工 / 批量 / 读不到不出这一行', () => {
  const s = (kind: string, extra: Record<string, unknown> = {}) => ({ ok: true as const, decision: 'allow' as const, basis: { kind } as never, auto: ['tier_auto', 'rule', 'dispatch_grant'].includes(kind), ...extra })
  assert.equal(autoAllowLineOf(s('tier_auto')), '放行 · 依据：自动档')
  assert.equal(autoAllowLineOf(s('rule', { rules: ['Bash(install *)', '预置只读命令'] })), '放行 · 依据：规则 Bash(install *)、预置只读命令')
  assert.equal(autoAllowLineOf(s('dispatch_grant')), '放行 · 依据：本次派工总是允许')
  assert.equal(autoAllowLineOf(s('manual')), undefined)
  assert.equal(autoAllowLineOf(s('batch')), undefined)
  assert.equal(autoAllowLineOf(undefined), undefined)
})
