/**
 * F018 T028 / T030 / T031：审批策略界面纯逻辑（approval-policy-model.ts）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { APPROVAL_TIERS, DEFAULT_APPROVAL_TIER } from '@qiaozhi/orkest-contracts'
import { DEFAULT_RED_LINES } from '@qiaozhi/orkest-core-domain'
import type { AnsweredApproval, ApprovalRuleRow, CliHandledCall, RedLine } from '@qiaozhi/orkest-core-service/types'

import {
  answeredRowOf, cliRowOf, DEFAULT_RED_LINES_COPY, DEFAULT_TIER, redLinesOfTask, redLinesWith, redLinesWithout, ruleRowOf, staleProcessNoteOf, subjectBrief,
  TIER_OPTIONS, scopeTierOf, tierBadgeText, tierExceptionOf, tierOfTask,
} from '../src/client/approval-policy-model.ts'

test('界面副本与 core-domain / contracts 不漂移：三档同序、缺省档相同、默认红线逐项相同', () => {
  assert.deepEqual(TIER_OPTIONS.map(t => t.id), [...APPROVAL_TIERS])
  assert.equal(DEFAULT_TIER, DEFAULT_APPROVAL_TIER)
  assert.deepEqual(DEFAULT_RED_LINES_COPY.map(r => ({ ...r })), DEFAULT_RED_LINES.map(r => ({ ...r })))
  for (const t of TIER_OPTIONS) assert.ok(t.note.length > 0, `${t.label} 缺一句说明`)
})

test('缺省读法（DR-001）：旧任务读作标准档 + 默认两条红线；空数组 = 删光，不补默认；徽标写档位与红线条数', () => {
  assert.equal(tierOfTask({}), 'standard')
  assert.equal(tierOfTask({ approval_tier: 'strict' }), 'strict')
  assert.equal(redLinesOfTask({}).length, 2)
  assert.deepEqual(redLinesOfTask({ red_lines: [] }), [])
  assert.equal(tierBadgeText({}), '审批 · 标准档 · 红线 2')
  assert.equal(tierBadgeText({ approval_tier: 'auto', red_lines: [] }), '审批 · 自动档 · 无红线')
})

test('成员卡例外：取本档那一句并带档名；执行器没声明或空白时不显示', () => {
  const ex = { tierExceptions: { standard: '命中本机 permissions.allow 的调用由 Claude 直接执行', auto: '  ' } }
  assert.equal(tierExceptionOf(ex, 'standard'), '标准档的例外：命中本机 permissions.allow 的调用由 Claude 直接执行')
  assert.equal(tierExceptionOf(ex, 'auto'), undefined)
  assert.equal(tierExceptionOf(ex, 'strict'), undefined)
  assert.equal(tierExceptionOf({}, 'standard'), undefined)
  assert.equal(tierExceptionOf(undefined, 'standard'), undefined)
})

test('红线增删按整体替换提交：删一条保留其余（内置标记随之带上）；加一条用户红线；空白或重复不提交', () => {
  const lines: readonly RedLine[] = DEFAULT_RED_LINES_COPY
  assert.deepEqual(redLinesWithout(lines, 'force_push'), [{ id: 'delete_outside_workspace', pattern: 'rm / rmdir / unlink / find -delete（工作区外）', label: '删除工作区外文件', builtin: true }])
  assert.deepEqual(redLinesWithout(redLinesWithout(lines, 'force_push') as RedLine[], 'delete_outside_workspace'), [], '删光后为空')
  const added = redLinesWith(lines, '  Bash(git reset --hard *) ')
  assert.deepEqual(added?.at(-1), { pattern: 'Bash(git reset --hard *)', label: 'Bash(git reset --hard *)' })
  assert.equal(added?.length, 3)
  assert.equal(redLinesWith(lines, '   '), 'empty')
  assert.equal(redLinesWith(lines, 'git push --force *'), 'duplicate')
  // F018-CODE-001：规则语法残缺 → 当场提示，不提交
  assert.equal(redLinesWith(lines, 'Bash(git reset --hard *'), 'invalid')
  assert.equal(redLinesWith(lines, 'Bash()'), 'invalid')
  // F018-CODE-010：括号不配对不是非法（按字面匹配），先提示、确认后才加
  for (const odd of ['Bash(git reset --hard *))', 'Bash((git reset --hard *)', 'Edit(/etc/**))', 'git reset --hard *)']) {
    assert.equal(redLinesWith(lines, odd), 'unbalanced', odd)
    const confirmed = redLinesWith(lines, odd, { confirmUnbalanced: true })
    assert.equal(Array.isArray(confirmed) ? confirmed.at(-1)?.pattern : confirmed, odd, odd)
  }
  for (const ok of ['Bash(echo ")" *)', 'Bash(echo $(date) *)', 'Edit(/tmp/a(1).txt)', "Edit(/tmp/it's)"]) assert.notEqual(typeof redLinesWith(lines, ok), 'string', ok)
})

const rule = (over: Partial<ApprovalRuleRow>): ApprovalRuleRow => ({
  rule_id: 'r1', scope_root: '/repo', tool: 'Bash', pattern: 'npm test *', lifetime: 'permanent', created_at: '2026-10-07T00:00:00Z', revoked: false, expired: false, active: true, ...over,
})

test('规则行：形如 Bash(npm test *)；派工授权写「总是允许（本次派工）」；状态按撤销 → 失效 → 生效判', () => {
  assert.deepEqual(ruleRowOf(rule({})), { match: 'Bash(npm test *)', life: '永久', status: 'active', statusText: '生效中' })
  assert.equal(ruleRowOf(rule({ tool: '*', pattern: '*', lifetime: 'dispatch', dispatch_id: 'd1' })).match, '总是允许（本次派工）')
  assert.equal(ruleRowOf(rule({ lifetime: 'dispatch', dispatch_id: 'd1', expired: true, active: false })).statusText, '已失效（派工已结算）')
  assert.equal(ruleRowOf(rule({ revoked: true, expired: true, active: false })).status, 'revoked')
})

test('调用摘要不显示 cwd（ACP 会话目录不是调用的实际目录）；缺摘要写「无摘要」', () => {
  assert.equal(subjectBrief({ tool: 'Bash', command: 'npm test', cwd: '/home/u/session-dir', cwd_source: 'unknown' }), 'Bash npm test')
  assert.equal(subjectBrief({ tool: 'Edit', paths: ['src/a.ts', 'src/b.ts'], cwd_source: 'reported' }), 'Edit src/a.ts src/b.ts')
  assert.equal(subjectBrief({ tool: 'WebFetch', domain: 'docs.python.org', cwd_source: 'unknown' }), 'WebFetch docs.python.org')
  assert.equal(subjectBrief(undefined), '无摘要')
})

test('放行记录两组：Orkest 应答写依据（规则带 id、红线卡注明红线）与结论；CLI 自行处理写结果并标入参未记录', () => {
  const answered = (over: Partial<AnsweredApproval>): AnsweredApproval => ({
    operationId: 'op1', dispatchId: 'd1', executionId: 'e1', basis: { kind: 'manual' }, outcome: 'allowed', answeredAt: '2026-10-07T00:00:00Z', ...over,
  })
  assert.deepEqual(answeredRowOf(answered({ subject: { tool: 'Bash', command: 'npm test', cwd_source: 'unknown' }, basis: { kind: 'rule', ref: 'r1' } }), DEFAULT_RED_LINES_COPY),
    { call: 'Bash npm test', basis: '规则 r1', outcome: '允许' })
  assert.equal(answeredRowOf(answered({ redLineId: 'force_push', outcome: 'denied' }), DEFAULT_RED_LINES_COPY).basis, '人工 · 红线：强推远端')
  assert.equal(answeredRowOf(answered({ basis: { kind: 'tier_auto' }, outcome: 'not_delivered' }), []).outcome, '未送达')
  const cli = (over: Partial<CliHandledCall>): CliHandledCall => ({ dispatchId: 'd1', executionId: 'e1', callId: 'c1', tool: 'Read', outcome: 'cli_executed', inputMissing: false, inputSupplemented: false, ...over })
  assert.deepEqual(cliRowOf(cli({ brief: 'src/a.ts' })), { call: 'Read src/a.ts', outcome: 'CLI 自行放行', inputMissing: false })
  assert.deepEqual(cliRowOf(cli({ tool: 'Edit', outcome: 'unknown', inputMissing: true })), { call: 'Edit', outcome: '未知', inputMissing: true })
  assert.equal(cliRowOf(cli({ outcome: 'cli_unsuccessful' })).outcome, 'CLI 处理 · 未成功')
})

test('F018 design §5.5：成员卡「当前进程仍按旧策略」写明启动档与下次拉起后的档', () => {
  assert.equal(staleProcessNoteOf({ launchTier: 'strict', currentTier: 'standard' }), '当前进程仍按旧策略（启动时为严格档）：下次拉起生效，之后按标准档')
})

test('F038-CODE-014：时间线当前档——有任务取任务档；独立会话取会话自身的档（不恒为标准）；都没有取缺省', () => {
  assert.equal(scopeTierOf({ approval_tier: 'auto' }, { approval_tier: 'strict' }), 'auto', '任务档优先')
  assert.equal(scopeTierOf(undefined, { approval_tier: 'strict' }), 'strict', '独立会话取会话档')
  assert.equal(scopeTierOf(undefined, { approval_tier: 'auto' }), 'auto')
  assert.equal(scopeTierOf(undefined, {}), 'standard', '旧会话缺字段按标准')
  assert.equal(scopeTierOf(undefined, undefined), 'standard')
  assert.equal(scopeTierOf({}, { approval_tier: 'strict' }), 'standard', '有任务但任务缺字段：按标准（任务档优先于会话档）')
})

test('F038-CODE-014 接线：时间线经 scopeTierOf 取档（不退回只看任务）', () => {
  const src = readFileSync(new URL('../src/client/views/room-timeline.tsx', import.meta.url), 'utf8')
  assert.match(src, /approvalTier=\{scopeTierOf\(state\.task\?\.status === 'ready' \? state\.task\.value : undefined, room\)\}/u)
})
