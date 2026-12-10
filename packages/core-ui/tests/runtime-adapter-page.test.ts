/**
 * F014 T022（spec FR-010 / FR-011 / FR-012 / FR-015 / AC-009 / AC-012）：工具两种口径、成员进程三态与内存「读不出」、长会话提示。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatBytes, longSessionHintOf, memberRowsOf, recycleFactOf, toolFactsOf, toolSectionOf } from '../src/client/views/runtime/runtime-model.ts'

test('工具表：完整清单 / 已调用过（注明不是完整清单）/ 尚未观测（写事实）', () => {
  const full = toolSectionOf({ observedTools: { completeness: 'full', builtin: ['Read'], mcp: ['mcp__x__y'], observedAt: 5, sessionId: 's' } })
  assert.equal(full.heading, '本会话带着的全部工具')
  assert.equal(full.note, undefined)
  assert.deepEqual([full.builtin, full.mcp, full.observedAt, full.sessionId], [['Read'], ['mcp__x__y'], 5, 's'])
  const called = toolSectionOf({ observedTools: { completeness: 'called', builtin: ['bash'], mcp: [], observedAt: 6 } })
  assert.equal(called.heading, '已调用过的工具')
  assert.equal(called.note, '不是完整清单')
  assert.equal(toolSectionOf({}).empty, '尚未观测 · 本次启动后还没有该执行器的成员会话')
})

test('成员进程：运行中 / 空闲 <时长> / 回收中 / 已回收；内存读不出写「读不出」不是 0；已回收没有内存', () => {
  const now = 3_600_000 * 2
  const rows = memberRowsOf([
    { sessionId: 'a', state: 'running', rssBytes: 1024 * 1024 * 500, recyclable: true, title: '修登录', comboLabel: 'Claude', roomId: 'r', participantId: 'p' },
    { sessionId: 'b', state: 'idle', idleSince: now - 25 * 60_000, recyclable: true },
    { sessionId: 'c', state: 'recycling', recyclable: true },
    { sessionId: 'd', state: 'recycled', rssBytes: 9, recyclable: true },
    { sessionId: 'e', state: 'idle', recyclable: false },
  ], now)
  assert.deepEqual(rows.map(r => r.stateText), ['运行中', '空闲 25 分钟', '回收中', '已回收', '空闲'], '回收中写明，不写成空闲')
  assert.deepEqual(rows.map(r => r.memory), ['500 MB', '读不出', '—', '—', '读不出'])
  assert.deepEqual([rows[0]?.owner, rows[0]?.member], ['修登录', 'Claude'])
  assert.equal(rows[1]?.owner, '（没有对应的派工记录）')
  assert.equal(rows[4]?.notRecyclable, true)
})

test('长会话：≥ 80% 才提示；CLI 不报不估算；进程行带读数', () => {
  assert.equal(longSessionHintOf(79, 100), undefined)
  assert.equal(longSessionHintOf(85, 100), '会话较长 · 85%')
  assert.equal(longSessionHintOf(undefined, 100), undefined)
  assert.equal(longSessionHintOf(10, 0), undefined)
  assert.equal(memberRowsOf([{ sessionId: 's', state: 'idle', recyclable: true, contextUsed: 90, contextWindow: 100 }])[0]?.longSession, '会话较长 · 90%')
})

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1024 * 1024 * 1024 * 3), '3.0 GB')
})

test('静态事实：有才出现；未知执行器不编', () => {
  assert.deepEqual(toolFactsOf('zcode'), ['不经审批：zcode 判为低风险的工具与只读 bash 直接执行、不来问', 'Orkest 屏蔽：ReadSessionContext、CronCreate、CronUpdate、CronDelete、CronList'])
  // F047：agy 的不经审批类（/tmp 写入、网页搜索）与被 Orkest 禁用的子代理 / 定时任务
  assert.deepEqual(toolFactsOf('agy').map(f => f.split('：')[0]), ['不经审批', 'Orkest 禁用'])
  assert.match(toolFactsOf('agy')[1] ?? '', /invoke_subagent.*schedule/u)
  assert.deepEqual(toolFactsOf('fake'), [])
})

test('F014-CODE-007：回收事实——不能续接 / 能续接但没有回收动词 / 会回收，文案不混', () => {
  const row = (recyclable: boolean) => ({ sessionId: 's', state: 'idle' as const, recyclable })
  assert.deepEqual(recycleFactOf({ capabilities: { resume: false }, memberProcesses: [row(false)] }), { kind: 'no_resume', note: '该执行器不能续接，空闲进程不回收' })
  const noVerb = recycleFactOf({ capabilities: { resume: true }, memberProcesses: [row(false)] })
  assert.equal(noVerb.kind, 'no_verb')
  assert.doesNotMatch('note' in noVerb ? noVerb.note : '', /不能续接/u)
  assert.deepEqual(recycleFactOf({ capabilities: { resume: true }, memberProcesses: [row(true)] }), { kind: 'recycles' })
  assert.deepEqual(recycleFactOf({ capabilities: { resume: true } }), { kind: 'unknown' }, '还没有成员进程：不写会回收')
})
