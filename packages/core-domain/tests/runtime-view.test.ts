/**
 * F014 T018（spec FR-003 / FR-005 / DR-001；design §4 `RuntimeView`）——运行时视图的汇总纯函数。
 *
 * 锁：
 * - 能力位恰好 11 项、顺序等于 `CAPABILITY_IDS`；值 / 来源三态（探测 / 声明 / 未知），`approvals_active` 只取探测值；
 * - 计数口径：适配器数 = 执行器 tab 数（dsh 原生 + 执行器，不含概览）；可用组合 = 非「不可派工」的执行器组合（不含「仅协调」）；在飞 = 运行中清单之和；
 * - 快照库占用读不出时缺省（不是 0）；成员进程数不含已回收；成员进程能对回所属 Room 与成员。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CAPABILITY_IDS } from '@qiaozhi/orkest-contracts'
import type { AdapterRuntimeInfo, CapabilityId, ExecutorListing, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import type { ComboTier, Dispatch, ExecutionRef, Room, RuntimeViewInput } from '../src/index.ts'
import { capabilityTableOf, executorStatusOf, nativeMemberOf, runtimeCountsOf, runtimeViewOf, tabsOf } from '../src/index.ts'

function listing(id: string, opts: { probed?: Partial<Record<CapabilityId, boolean>>; declared?: Partial<Record<CapabilityId, boolean>>; reasons?: Partial<Record<CapabilityId, string>>; state?: 'online' | 'offline'; mismatches?: readonly CapabilityId[] } = {}): ExecutorListing {
  const details = CAPABILITY_IDS.map(cid => {
    const probed = opts.probed?.[cid]
    const declared = opts.declared?.[cid] ?? false
    return { id: cid, declared, ...(probed === undefined ? {} : { probed }), effective: probed ?? (cid === 'approvals_active' ? false : declared), source: probed === undefined ? 'declaration' as const : 'probe' as const, reason: opts.reasons?.[cid] ?? `${cid} 的原因`, mismatch: opts.mismatches?.includes(cid) === true }
  })
  return {
    descriptor: { id, ownerPackage: `pkg-${id}`, protocolFamily: 'claude_stream_json' },
    capabilities: { executorId: id, state: opts.state ?? 'online', bits: Object.fromEntries(details.map(d => [d.id, d.effective])) as never, details, mismatches: opts.mismatches ?? [] },
  }
}

const adapter = (id: string, extra: Partial<AdapterRuntimeInfo> = {}): AdapterRuntimeInfo => ({ executorId: id, runtimeId: 'local', state: 'online', observedAt: 1000, ...extra })
const runtime = (adapters: readonly AdapterRuntimeInfo[]): RuntimeInfo => ({ runtimeId: 'local', hostname: 'dev-host', kind: 'local', state: 'online', observedAt: 1000, adapters })

function room(id: string, title: string): Room { return { room_id: id, title, state: 'active', created_at: '2026-11-01T00:00:00.000Z' } }
function dispatch(id: string, roomId: string, comboRef: string, extra: Partial<Dispatch> = {}): Dispatch {
  return { dispatch_id: id, room_id: roomId, origin: 'user', target_participant_id: `par_${id}`, combo_snapshot: { executor_id: comboRef.split('/')[0]!, combo_ref: comboRef, combo_label: `标签 ${comboRef}` }, instruction: 'x', context_sources: [], adoption: 'pending', state: 'submitted', idempotency_key: id, created_at: '2026-11-01T00:00:00.000Z', ...extra } as Dispatch
}
function execution(id: string, dispatchId: string, executorId: string, sessionId: string, extra: Partial<ExecutionRef> = {}): ExecutionRef {
  return { execution_id: id, dispatch_id: dispatchId, sequence: 1, executor_id: executorId, runtime_id: 'local', executor_session_id: sessionId, observed_state: 'running', cold_start: true, started_at: '2026-11-01T01:00:00.000Z', last_observed_at: '2026-11-01T01:00:00.000Z', ...extra } as ExecutionRef
}

function input(extra: Partial<RuntimeViewInput> = {}): RuntimeViewInput {
  return {
    runtime: runtime([adapter('claude-code'), adapter('codex')]),
    listings: [listing('claude-code'), listing('codex')],
    displayNameOf: id => ({ 'claude-code': 'Claude Code', codex: 'Codex' })[id] ?? id,
    combos: [
      { comboRef: 'claude-code/opus', label: 'Claude · opus', availability: 'available', executorId: 'claude-code', model: 'opus', rateLimits: false },
      { comboRef: 'codex/gpt', label: 'Codex · gpt', availability: 'unknown', reason: '目录未刷新', executorId: 'codex', model: 'gpt', rateLimits: false },
      { comboRef: 'codex/old', label: 'Codex · old', availability: 'unavailable', reason: '执行器离线', executorId: 'codex', model: 'old', rateLimits: false },
    ],
    tiers: [],
    rooms: [room('rom_1', '修登录'), room('rom_2', '独立会话')],
    dispatches: [],
    executions: [],
    native: { available: true, routes: [{ comboRef: 'dsh-native/deepseek/chat', label: 'deepseek · chat' }], unlisted: [] },
    snapshotStore: { bytes: 2048, root: '/home/x/.dsh/orkest/workspace-snapshots' },
    probing: false,
    ...extra,
  }
}

test('能力位表恰好 11 项、顺序等于 CAPABILITY_IDS；值与来源三态各一例', () => {
  const rows = capabilityTableOf(listing('x', {
    probed: { resume: true, stop: false },
    declared: { stream_events: true },
    reasons: { stop: '执行器不能中断当前轮' },
  }), adapter('x'))
  assert.deepEqual(rows.map(r => r.id), [...CAPABILITY_IDS])
  const byId = new Map(rows.map(r => [r.id, r]))
  assert.deepEqual(byId.get('resume'), { id: 'resume', value: true, source: 'probed', reason: 'resume 的原因' })
  assert.deepEqual(byId.get('stop'), { id: 'stop', value: false, source: 'probed', reason: '执行器不能中断当前轮' })
  assert.deepEqual(byId.get('stream_events'), { id: 'stream_events', value: true, source: 'declared', reason: 'stream_events 的原因' })
  // approvals_active 只取探测值：没探测到是「未知」，不是不支持。
  assert.deepEqual(byId.get('approvals_active'), { id: 'approvals_active', value: 'unknown', source: 'unknown', reason: 'approvals_active 的原因' })
})

test('能力位：状态未知时没有探测值的位一律 `?`（不按声明值断言）', () => {
  const rows = capabilityTableOf(listing('x', { declared: { resume: true } }), adapter('x', { state: 'offline', stateUnknown: true, reason: '状态未知：超时' }))
  assert.equal(rows.find(r => r.id === 'resume')?.value, 'unknown')
  assert.equal(rows.find(r => r.id === 'resume')?.source, 'unknown')
})

test('能力位：声明与探测不一致的位标 mismatch', () => {
  const rows = capabilityTableOf(listing('x', { declared: { rate_limits: true }, probed: { rate_limits: false }, mismatches: ['rate_limits'] }), adapter('x'))
  assert.equal(rows.find(r => r.id === 'rate_limits')?.mismatch, true)
  assert.equal(rows.find(r => r.id === 'resume')?.mismatch, undefined)
})

test('executorStatusOf 与原 executors() 口径一致：能力位取生效值、原因原样、离线带原因、状态未知不算确定性离线', () => {
  const online = executorStatusOf(listing('codex', { probed: { stop: true }, reasons: { stop: '支持' } }), adapter('codex', { rateLimits: [{ label: '5h', usedPercent: 3 }], rateLimitsNote: '注' }), 'Codex')
  assert.equal(online.online, true)
  assert.equal(online.capabilities.stop, true)
  assert.equal(online.capabilityReasons.stop, '支持')
  assert.deepEqual(online.rateLimits, [{ label: '5h', usedPercent: 3 }])
  const offline = executorStatusOf(listing('codex', { state: 'offline' }), adapter('codex', { state: 'offline', reason: '未登录' }), 'Codex')
  assert.equal(offline.online, false)
  assert.equal(offline.reason, '未登录')
  assert.equal(offline.stateUnknown, undefined)
  const unknown = executorStatusOf(listing('codex', { state: 'offline' }), adapter('codex', { state: 'offline', stateUnknown: true, reason: '状态未知：x' }), 'Codex')
  assert.equal(unknown.stateUnknown, true)
})

test('汇总：组合按执行器归类并带档次；未标的没有 tier', () => {
  const tiers: ComboTier[] = [{ id: 't1', combo_ref: 'claude-code/opus', tier: 'strong', source: 'user', basis: '用户指定', updated_at: '2026-11-01T00:00:00.000Z' }]
  const view = runtimeViewOf(input({ tiers }))
  const claude = view.executors.find(e => e.executorId === 'claude-code')!
  assert.equal(claude.combos.length, 1)
  assert.deepEqual(claude.combos[0]?.tier, { value: 'strong', source: 'user', basis: '用户指定' })
  assert.equal(view.executors.find(e => e.executorId === 'codex')!.combos[0]?.tier, undefined)
})

test('汇总：在飞执行归到执行器、带 Room 标题与组合标签；终态执行不算', () => {
  const view = runtimeViewOf(input({
    dispatches: [dispatch('d1', 'rom_1', 'codex/gpt', { mode: 'implement' } as never), dispatch('d2', 'rom_2', 'codex/gpt')],
    executions: [execution('e1', 'd1', 'codex', 'ses_1'), execution('e2', 'd2', 'codex', 'ses_2', { observed_state: 'completed' })],
  }))
  const codex = view.executors.find(e => e.executorId === 'codex')!
  assert.equal(codex.inflight.length, 1)
  assert.deepEqual(codex.inflight[0], { executionId: 'e1', dispatchId: 'd1', roomId: 'rom_1', sessionId: 'ses_1', title: '修登录', participantId: 'par_d1', comboLabel: '标签 codex/gpt', mode: 'implement', startedAt: '2026-11-01T01:00:00.000Z', observedState: 'running' })
})

test('汇总：成员进程对回所属 Room 与成员；对不上的如实只留会话 id；上下文占用取该会话最近一轮', () => {
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code', { memberProcesses: [
      { sessionId: 'ses_1', state: 'idle', idleSince: 500, rssBytes: 2000, recyclable: true },
      { sessionId: 'ses_gone', state: 'running', recyclable: true },
    ] }), adapter('codex')]),
    dispatches: [dispatch('d1', 'rom_1', 'claude-code/opus')],
    executions: [
      execution('e0', 'd1', 'claude-code', 'ses_1', { observed_state: 'completed', started_at: '2026-11-01T00:00:00.000Z', context_used: 10, context_window: 100 }),
      execution('e1', 'd1', 'claude-code', 'ses_1', { observed_state: 'completed', started_at: '2026-11-01T02:00:00.000Z', context_used: 85, context_window: 100 }),
    ],
  }))
  const rows = view.executors.find(e => e.executorId === 'claude-code')!.memberProcesses!
  assert.deepEqual(rows[0], { sessionId: 'ses_1', state: 'idle', idleSince: 500, rssBytes: 2000, recyclable: true, roomId: 'rom_1', title: '修登录', participantId: 'par_d1', comboLabel: '标签 claude-code/opus', contextUsed: 85, contextWindow: 100 })
  assert.deepEqual(rows[1], { sessionId: 'ses_gone', state: 'running', recyclable: true })
})

test('机器读数：进程数不含已回收、另记已回收数；快照库占用读不出时没有 bytes（不是 0）', () => {
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code', { memberProcesses: [
      { sessionId: 'a', state: 'running', recyclable: true }, { sessionId: 'b', state: 'idle', recyclable: true }, { sessionId: 'c', state: 'recycling', recyclable: true }, { sessionId: 'd', state: 'recycled', recyclable: true },
    ] }), adapter('codex', { memberProcesses: [{ sessionId: 'e', state: 'idle', recyclable: false }] })]),
    snapshotStore: { root: '/r' },
  }))
  assert.equal(view.machine.processCount, 4)
  assert.equal(view.machine.recycledCount, 1)
  assert.deepEqual(view.machine.snapshotStore, { root: '/r' })
  assert.equal('bytes' in view.machine.snapshotStore, false)
})

test('执行器级事实原样带上：版本告警、接入、登录、工具观测、审批面、本机用量、成员用量；旧执行器不报时全部缺省', () => {
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code', {
      cliVersion: '2.1.0', versionWarning: '版本低', cliPath: '/bin/claude', auth: { mode: 'cli_login', state: 'signed_in' },
      observedTools: { completeness: 'full', builtin: ['Read'], mcp: [], observedAt: 5 }, approvalSurface: { injected: ['bash: ask'] }, localUsage: { label: 'x', window: '7d', turns: 1 },
    }), adapter('codex')]),
    memberUsage: new Map([['claude-code', { label: 'Orkest 成员', window: '近 7 天', sessions: 1, turns: 2, totalTokens: 30 }]]),
  }))
  const claude = view.executors.find(e => e.executorId === 'claude-code')!
  assert.equal(claude.version, '2.1.0')
  assert.equal(claude.versionWarning, '版本低')
  assert.equal(claude.cliPath, '/bin/claude')
  assert.deepEqual(claude.auth, { mode: 'cli_login', state: 'signed_in' })
  assert.equal(claude.observedTools?.completeness, 'full')
  assert.deepEqual(claude.approvalSurface, { injected: ['bash: ask'] })
  assert.equal(claude.localUsage?.turns, 1)
  assert.equal(claude.memberUsage?.totalTokens, 30)
  const codex = view.executors.find(e => e.executorId === 'codex')!
  for (const k of ['version', 'versionWarning', 'cliPath', 'auth', 'observedTools', 'approvalSurface', 'localUsage', 'memberUsage', 'memberProcesses']) assert.equal(k in codex, false, k)
})

test('计数口径：适配器数 = 执行器 tab 数（含 dsh 原生、含停用、不含概览）；可用组合不含不可派工与仅协调；在飞 = 运行中清单之和', () => {
  const view = runtimeViewOf(input({
    dispatches: [dispatch('d1', 'rom_1', 'codex/gpt')],
    executions: [execution('e1', 'd1', 'codex', 'ses_1')],
  }))
  const inventory = [{ moduleName: '@qiaozhi/orkest-executor-claude-code', enabled: true, fiberPhase: 'active' as const }, { moduleName: '@qiaozhi/orkest-executor-codex', enabled: true, fiberPhase: 'active' as const }, { moduleName: '@qiaozhi/orkest-executor-zcode', enabled: false, fiberPhase: null }]
  const tabs = tabsOf(view.executors, inventory)
  const counts = runtimeCountsOf(view, tabs)
  assert.equal(tabs.filter(t => t.kind !== 'overview').length, 4) // dsh 原生 + claude + codex + 停用的 zcode
  assert.equal(counts.adapters, 4)
  assert.equal(counts.dispatchableCombos, 2) // available + unknown（状态未知不判不可派工，与组合菜单同口径）；unavailable 与 dsh 原生不算
  assert.equal(counts.inflight, 1)
})

test('F014-CODE-004：派工已结束（已放弃）的执行不算在飞，即使 ExecutionRef 停在 unknown', () => {
  const view = runtimeViewOf(input({
    dispatches: [dispatch('open', 'rom_1', 'codex/gpt'), dispatch('gone', 'rom_1', 'codex/gpt', { state: 'failed', failure_code: 'start_interrupted' })],
    rooms: [room('rom_1', '任务')],
    executions: [execution('e-open', 'open', 'codex', 's-open', { observed_state: 'unknown' }), execution('e-gone', 'gone', 'codex', 's-gone', { observed_state: 'unknown' })],
  }))
  assert.deepEqual(view.executors.find(e => e.executorId === 'codex')!.inflight.map(r => r.dispatchId), ['open'])
})

test('F014-CODE-008：换会话后旧会话的进程行不再带占用（没有「换新会话」入口），当前会话照常带', () => {
  const par = { target_participant_id: 'par_m' }
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code', { memberProcesses: [{ sessionId: 's-old', state: 'idle', recyclable: true }, { sessionId: 's-new', state: 'idle', recyclable: true }] }), adapter('codex')]),
    dispatches: [dispatch('d-old', 'rom_1', 'claude-code/opus', { ...par, state: 'settled' }), dispatch('d-new', 'rom_1', 'claude-code/opus', { ...par, state: 'settled' })],
    rooms: [room('rom_1', '任务')],
    executions: [
      execution('e-old', 'd-old', 'claude-code', 's-old', { observed_state: 'completed', started_at: '2026-11-01T01:00:00.000Z', context_used: 900, context_window: 1000 }),
      execution('e-new', 'd-new', 'claude-code', 's-new', { observed_state: 'completed', started_at: '2026-11-01T02:00:00.000Z', context_used: 10, context_window: 1000 }),
    ],
  }))
  const rows = view.executors.find(e => e.executorId === 'claude-code')!.memberProcesses!
  assert.equal(rows.find(r => r.sessionId === 's-old')?.contextUsed, undefined)
  assert.equal(rows.find(r => r.sessionId === 's-new')?.contextUsed, 10)
})

// ---- F041 T018 / FR-008 / AC-008：原生 tab 两态（可用 / 不可用），计数口径与派工菜单一致 ----

const NATIVE_COMBO = { comboRef: 'dsh-native//deepseek-official%2Fdeepseek-flash/', label: 'dsh · deepseek-official · deepseek-flash', availability: 'available' as const, executorId: 'dsh-native', model: 'deepseek-official/deepseek-flash', rateLimits: false }

test('F041 可用态：原生成员执行器在线——只有一个「dsh 原生」tab（不另出执行器 tab）、它的组合计入可用组合、nativeMemberOf 可用并带执行器事实', () => {
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code'), adapter('codex'), adapter('dsh-native', { cliVersion: '0.2.1-alpha.1' })]),
    listings: [listing('claude-code'), listing('codex'), listing('dsh-native', { probed: { stop: true } })],
    combos: [...input().combos, NATIVE_COMBO],
  }))
  const inventory = [{ moduleName: '@qiaozhi/orkest-executor-claude-code', enabled: true, fiberPhase: 'active' as const }, { moduleName: '@qiaozhi/orkest-executor-codex', enabled: true, fiberPhase: 'active' as const }, { moduleName: '@qiaozhi/orkest-executor-dsh-native', enabled: true, fiberPhase: 'active' as const }]
  const tabs = tabsOf(view.executors, inventory)
  assert.deepEqual(tabs.map(t => [t.key, t.kind]), [['overview', 'overview'], ['dsh-native', 'native'], ['claude-code', 'executor'], ['codex', 'executor']])
  const counts = runtimeCountsOf(view, tabs)
  assert.equal(counts.adapters, 3)
  assert.equal(counts.dispatchableCombos, 3, 'claude + codex(unknown) + 原生：原生组合可用即计入')
  const member = nativeMemberOf(view.executors)
  assert.equal(member.state, 'available')
  assert.equal(member.state === 'available' ? member.executor.version : undefined, '0.2.1-alpha.1')
})

test('F041 不可用态：原生成员执行器离线或没加载——写原因、组合不计入；原有「仅协调」口径不变', () => {
  const offline = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code'), adapter('codex'), adapter('dsh-native', { state: 'offline', reason: 'protocol：dsh 成员拉起前核验不通过：启用行集合多了 mcp-planted' })]),
    listings: [listing('claude-code'), listing('codex'), listing('dsh-native', { state: 'offline' })],
    combos: [...input().combos, { ...NATIVE_COMBO, availability: 'unavailable' as const, reason: '执行器离线' }],
  }))
  const tabs = tabsOf(offline.executors, undefined)
  assert.deepEqual(tabs.map(t => t.key), ['overview', 'dsh-native', 'claude-code', 'codex'])
  assert.equal(runtimeCountsOf(offline, tabs).dispatchableCombos, 2, '不可用的原生组合不计入')
  const down = nativeMemberOf(offline.executors)
  assert.equal(down.state, 'unavailable')
  assert.match(down.state === 'unavailable' ? down.reason : '', /启用行集合多了 mcp-planted/u)
  const absent = nativeMemberOf(runtimeViewOf(input()).executors)
  assert.equal(absent.state, 'unavailable', '成员执行器行没加载（e2e 缺省停用）即不可用')
  assert.match(absent.state === 'unavailable' ? absent.reason : '', /没有加载/u)
})

test('F041 executorNotes：在线时随执行器行透出（如跳过写了字面密钥的 provider），不借 userMcpNote', () => {
  const view = runtimeViewOf(input({
    runtime: runtime([adapter('claude-code'), adapter('codex'), adapter('dsh-native', { executorNotes: ['跳过 provider leaky：密钥写在配置里'] })]),
    listings: [listing('claude-code'), listing('codex'), listing('dsh-native')],
  }))
  const native = view.executors.find(e => e.executorId === 'dsh-native')!
  assert.deepEqual(native.executorNotes, ['跳过 provider leaky：密钥写在配置里'])
  assert.equal(native.userMcpNote, undefined)
})
