/**
 * F018 T013：审批策略的存储扩展（design §3；DR-001 / DR-002 / DR-003 / DR-004；AC-010）。
 *
 * 锁住会静默失效的四件事：
 * 1. **旧记录可读**：缺新字段的旧任务 / 旧派工 / 旧审批 operation 过新 schema，读取辅助给出缺省（标准档、默认两条红线、
 *    无快照、「人工 · 无摘要」）——新字段写成 required 会让旧记录被 backup-and-skip 挪走（静默失效清单 #2）；
 * 2. **空红线 ≠ 缺省**：用户删光的 `[]` 原样为空，不补默认；
 * 3. **旧 domain 升级**：12 表目录用 13 表 spec 重开，旧记录原样读回，新表可写，重启后原样读回（真实 domain 实测）；
 * 4. 新字段全部登记进 schema（漏登记会被 zod 静默剥离）；写入一律经 `CoreStore.put`，坏值当场被拒（#11）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  DEFAULT_RED_LINES, RED_LINE_DELETE_OUTSIDE_WORKSPACE, RED_LINE_FORCE_PUSH, approvalIntentFacts, dispatchApprovalTier, taskApprovalTier, taskRedLines,
} from '@qiaozhi/orkest-core-domain'
import type { ApprovalRule, Dispatch, Operation, Task } from '@qiaozhi/orkest-core-domain'

import { CORE_DOMAIN_SPEC, CORE_TABLES, createCoreStore, recordSchemas } from '../src/index.ts'
import { bootRealDomain, tempRoot } from './support/real-domain.ts'

const AT = '2026-10-07T10:00:00.000Z'

const LEGACY_TASK = {
  task_id: 'tsk_legacy', goal: '修登录', lifecycle: 'open', work_state: 'idle', pinned: false, starred: false, created_at: AT, updated_at: AT,
} as const satisfies Task
const LEGACY_DISPATCH = {
  dispatch_id: 'dsp_legacy', room_id: 'rom_1', task_id: 'tsk_legacy', origin: 'user', target_participant_id: 'par_a',
  combo_snapshot: { executor_id: 'codex' }, instruction: '@codex 干活', context_sources: ['tsk_legacy'], adoption: 'pending',
  state: 'settled', idempotency_key: 'k1', created_at: AT, submitted_at: AT, settled_at: AT, mode: 'implement', mode_source: 'default',
} as const satisfies Dispatch
/** F018 之前的审批 operation：intent 只有 request_id / decision / session_id。 */
const LEGACY_APPROVAL_OP = {
  operation_id: 'opr_legacy', kind: 'approval', state: 'settled', dispatch_id: 'dsp_legacy', execution_id: 'exe_1',
  intent: { request_id: 'r1', decision: 'allow', session_id: 'ses_1' }, outcome: 'delivered', created_at: AT, settled_at: AT,
} as const satisfies Operation

const RULE: ApprovalRule = {
  rule_id: 'arl_0123abcd', scope_root: '/home/u/repo', tool: 'Bash', pattern: 'npm test', lifetime: 'permanent',
  source_operation_id: 'opr_1', created_at: AT,
}
const GRANT: ApprovalRule = {
  rule_id: 'arl_grant', scope_root: '/home/u/repo', tool: '*', pattern: '*', lifetime: 'dispatch', dispatch_id: 'dsp_legacy', created_at: AT,
}

test('DR-001：旧任务缺 approval_tier / red_lines 照常过 schema，读作标准档与默认两条红线，且不回填', () => {
  assert.deepEqual(recordSchemas.tasks.parse(LEGACY_TASK), LEGACY_TASK, '读回原样：没有被补上新字段')
  assert.equal(taskApprovalTier(LEGACY_TASK), 'standard')
  const lines = taskRedLines(LEGACY_TASK)
  assert.deepEqual(lines.map(l => l.id), [RED_LINE_FORCE_PUSH, RED_LINE_DELETE_OUTSIDE_WORKSPACE])
  assert.deepEqual(lines.map(l => l.id), ['force_push', 'delete_outside_workspace'], 'id 字面量锁死：规则 / 留痕按 id 引用')
  assert.ok(lines.every(l => l.builtin === true && l.label.length > 0 && l.pattern.length > 0))
  for (const line of DEFAULT_RED_LINES) assert.ok(recordSchemas.tasks.safeParse({ ...LEGACY_TASK, red_lines: [line] }).success, '默认红线本身可落盘')
  assert.ok(Object.isFrozen(DEFAULT_RED_LINES) && DEFAULT_RED_LINES.every(l => Object.isFrozen(l)), '共享默认值冻结，调用方改不动')
})

test('DR-001：空红线 ≠ 缺省——用户删光的 [] 原样为空，不补默认；显式档位原样读出', () => {
  const emptied = { ...LEGACY_TASK, approval_tier: 'strict', red_lines: [] } as const satisfies Task
  assert.deepEqual(recordSchemas.tasks.parse(emptied), emptied)
  assert.deepEqual(taskRedLines(emptied), [])
  assert.equal(taskApprovalTier(emptied), 'strict')
  const custom = { ...LEGACY_TASK, approval_tier: 'auto', red_lines: [{ id: 'rl_prod', pattern: 'kubectl * --context prod*', label: '动生产集群' }] } as const satisfies Task
  assert.deepEqual(taskRedLines(recordSchemas.tasks.parse(custom)), custom.red_lines, '用户自建红线不带 builtin')
})

test('DR-003：旧派工缺 approval_tier_snapshot 照常过 schema，读作「无快照」（不回填，#7）；有快照原样保留', () => {
  assert.deepEqual(recordSchemas.dispatches.parse(LEGACY_DISPATCH), LEGACY_DISPATCH)
  assert.equal(dispatchApprovalTier(LEGACY_DISPATCH), undefined)
  const snap = { ...LEGACY_DISPATCH, approval_tier_snapshot: 'strict' } as const satisfies Dispatch
  assert.equal(dispatchApprovalTier(recordSchemas.dispatches.parse(snap)), 'strict')
})

test('DR-004：旧审批 operation 缺 call_id / subject / basis / action 照常过 schema，读作「人工 · 无摘要」', () => {
  assert.deepEqual(recordSchemas.operations.parse(LEGACY_APPROVAL_OP), LEGACY_APPROVAL_OP)
  assert.deepEqual(approvalIntentFacts(LEGACY_APPROVAL_OP.intent), { basis: { kind: 'manual' } })
  assert.deepEqual(approvalIntentFacts(undefined), { basis: { kind: 'manual' } }, 'intent 缺失同样按人工')
  assert.deepEqual(approvalIntentFacts({ basis: { kind: 'telepathy' }, subject: 'Bash' }), { basis: { kind: 'manual' } }, '形状不对不猜')
  const intent = {
    request_id: 'r2', decision: 'allow', session_id: 'ses_1', call_id: 'toolu_1',
    subject: { tool: 'Bash', call_id: 'toolu_1', command: 'npm test', cwd: '/ws', cwd_source: 'per_command' },
    basis: { kind: 'rule', ref: 'arl_0123abcd' }, action: { remember: [{ tool: 'Bash', pattern: 'npm test' }], rule_ids: ['arl_0123abcd'] },
  }
  assert.ok(recordSchemas.operations.safeParse({ ...LEGACY_APPROVAL_OP, operation_id: 'opr_new', intent }).success, 'intent 仍是 unknown：扩展不改 schema')
  assert.deepEqual(approvalIntentFacts(intent), { call_id: intent.call_id, subject: intent.subject, basis: intent.basis, action: intent.action })
})

test('DR-002：approval_rules 的 dispatch 寿命必带 dispatch_id；寿命只有两种', () => {
  assert.deepEqual(recordSchemas.approval_rules.parse(RULE), RULE)
  assert.deepEqual(recordSchemas.approval_rules.parse(GRANT), GRANT)
  const { dispatch_id: _dropped, ...noDispatch } = GRANT
  assert.equal(recordSchemas.approval_rules.safeParse(noDispatch).success, false, "lifetime = 'dispatch' 缺 dispatch_id 读时无从判失效")
  assert.equal(recordSchemas.approval_rules.safeParse({ ...RULE, lifetime: 'session' }).success, false)
  assert.ok(recordSchemas.approval_rules.safeParse({ ...RULE, revoked_at: AT }).success, '撤销只追加时刻，记录保留')
})

/** 升级之前的 spec：F018 之前的 12 张表（同名同版本），用来构造真实的旧目录。F016 起之后追加的表也一并排除。 */
function legacySpec() {
  // F015 T008 起表集合继续追加：「F018 之前」= 去掉 approval_rules 及其后追加的表
  const tables = CORE_TABLES.slice(0, CORE_TABLES.indexOf('approval_rules'))
  assert.equal(tables.length, 12)
  return defineDomain({
    ...CORE_DOMAIN_SPEC,
    tables: Object.fromEntries(tables.map(name => [name, domainTable<string, unknown>(recordSchemas[name])])),
  } as never)
}

test('AC-010：12 表旧目录用 13 表 spec 重开——旧任务 / 派工 / 审批 operation 原样读回，新表 put / get，重启后新字段与规则原样读回', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const old = await a.facility.open(legacySpec()) as { table(n: string): { put(k: string, v: unknown): Promise<void> }; close(): Promise<void> }
    await old.table('tasks').put(LEGACY_TASK.task_id, LEGACY_TASK)
    await old.table('dispatches').put(LEGACY_DISPATCH.dispatch_id, LEGACY_DISPATCH)
    await old.table('operations').put(LEGACY_APPROVAL_OP.operation_id, LEGACY_APPROVAL_OP)
    await old.close()
    await a.dispose()

    const b = await bootRealDomain(tmp.root)
    const s1 = createCoreStore(b.facility)
    await s1.open()
    const task = s1.get('tasks', LEGACY_TASK.task_id)
    assert.deepEqual(task, LEGACY_TASK, '旧任务没进备份跳过，也没被回填')
    assert.equal(taskApprovalTier(task!), 'standard')
    assert.equal(taskRedLines(task!).length, 2)
    assert.deepEqual(s1.get('dispatches', LEGACY_DISPATCH.dispatch_id), LEGACY_DISPATCH)
    assert.deepEqual(s1.get('operations', LEGACY_APPROVAL_OP.operation_id), LEGACY_APPROVAL_OP)
    assert.deepEqual(s1.list('approval_rules'), [], '新表起始为空')
    await s1.put('approval_rules', RULE)
    await s1.put('approval_rules', GRANT)
    assert.deepEqual(s1.get('approval_rules', RULE.rule_id), RULE)
    await s1.put('tasks', { ...LEGACY_TASK, task_id: 'tsk_new', approval_tier: 'strict', red_lines: [] })
    await s1.put('dispatches', { ...LEGACY_DISPATCH, dispatch_id: 'dsp_new', approval_tier_snapshot: 'auto' })
    await s1.close()
    await b.dispose()

    const c = await bootRealDomain(tmp.root)
    const s2 = createCoreStore(c.facility)
    await s2.open()
    assert.deepEqual(s2.get('approval_rules', RULE.rule_id), RULE)
    assert.deepEqual(s2.get('approval_rules', GRANT.rule_id), GRANT)
    const fresh = s2.get('tasks', 'tsk_new')
    assert.deepEqual([fresh?.approval_tier, fresh?.red_lines], ['strict', []], '空红线落盘后仍是 []，不被当成缺省')
    assert.equal(s2.get('dispatches', 'dsp_new')?.approval_tier_snapshot, 'auto')
    assert.deepEqual(s2.get('tasks', LEGACY_TASK.task_id), LEGACY_TASK)
    await s2.close()
    await c.dispose()
  } finally { await tmp.cleanup() }
})

test('经 CoreStore.put 写入（#11）：坏档位、坏寿命、缺 dispatch_id、非 path-safe 的 rule_id 当场被拒', async () => {
  const tmp = await tempRoot()
  try {
    const a = await bootRealDomain(tmp.root)
    const store = createCoreStore(a.facility)
    await store.open()
    await assert.rejects(store.put('tasks', { ...LEGACY_TASK, approval_tier: 'loose' } as never))
    await assert.rejects(store.put('tasks', { ...LEGACY_TASK, red_lines: [{ id: 'x', pattern: '', label: 'x' }] } as never), '空 pattern 不落盘')
    await assert.rejects(store.put('tasks', { ...LEGACY_TASK, red_lines: [{ id: 'x', pattern: 'p', label: 'x', builtin: false }] } as never), 'builtin 只认 true')
    await assert.rejects(store.put('dispatches', { ...LEGACY_DISPATCH, approval_tier_snapshot: 'none' } as never))
    await assert.rejects(store.put('approval_rules', { ...RULE, lifetime: 'session' } as never))
    await assert.rejects(store.put('approval_rules', { ...GRANT, dispatch_id: undefined }))
    await assert.rejects(store.put('approval_rules', { ...RULE, rule_id: 'arl:/repo' }), /path-safe/u)
    assert.deepEqual(store.list('approval_rules'), [], '被拒的一条都没写进去')
    await store.close()
    await a.dispose()
  } finally { await tmp.cleanup() }
})
