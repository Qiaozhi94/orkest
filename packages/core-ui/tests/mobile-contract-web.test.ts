/**
 * F044 T005（spec AC-018 / AC-020 / AC-021 / AC-022 / UX-006；design §8）—— web 对照夹具：web 的任务面 / 会话面模型、dsh 会话判定、
 * 行菜单与格式化函数用**真实实现**跑 `mobile-contract-web-cases.ts` 的输入，导出 `{name, input, output}`，与入库的
 * `tests/fixtures/mobile-contract/web/*.json` 逐字节比对。orkest-go 的同名 Dart 实现对这些夹具逐例一致（T033 / T034 / T035 / T038 / T044）。
 *
 * 放在 core-ui 的测试里：模型是 core-ui 客户端代码，不让 core-service 的测试去 import 它（插件之间不 value-import，静默失效 #5）。
 * 时区固定 `Asia/Shanghai`；web 实现里缺省取 `Date.now()` 的地方（归档视图的副行）在生成期间钉在夹具的 `NOW`。
 *
 * 重新生成：ORKEST_UPDATE_CONTRACT=1 node --test packages/core-service/tests/mobile-contract.test.ts packages/core-ui/tests/mobile-contract-web.test.ts
 */
process.env.TZ = 'Asia/Shanghai'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { REPO_ROOT, contractSchemaOf } from '../../core-service/tests/support/contract-schema.ts'
import { FIXTURE_DIR, compareSnapshot, diffAgainstStored, schemaErrors } from '../../core-service/tests/support/contract-snapshot.ts'
import { CONTRACT_IMPORTS } from '../../core-service/tests/support/mobile-contract-types.ts'
import { formatFixture, hostTerminalFixture, nativeFixture, rowMenuFixture, taskRailFixture, threadRailFixture } from './mobile-contract-web-cases.ts'
import type { WebFixture } from './mobile-contract-web-cases.ts'
import { NOW, ROOM_ROWS, TASK_ROWS } from './mobile-contract-web-rows.ts'

function pinnedNow<T>(run: () => T): T {
  const real = Date.now
  Date.now = () => NOW
  try { return run() } finally { Date.now = real }
}

const FIXTURES: Readonly<Record<string, WebFixture>> = pinnedNow(() => ({
  'task-rail.json': taskRailFixture(),
  'thread-rail.json': threadRailFixture(),
  'native-model.json': nativeFixture(),
  'row-menu.json': rowMenuFixture(),
  'format.json': formatFixture(),
  'host-terminal-workspace.json': hostTerminalFixture(),
}))

const casesOf = (file: string): readonly { name: string; input: unknown; output: unknown }[] => FIXTURES[file]!.cases

test('web/*.json：真实实现的 {input, output}，与入库夹具逐字节一致', () => {
  assert.deepEqual(Object.entries(FIXTURES).flatMap(([file, fixture]) => compareSnapshot(`web/${file}`, { timeZone: 'Asia/Shanghai', now: NOW, ...fixture })), [])
  assert.deepEqual(readdirSync(join(FIXTURE_DIR, 'web')).sort(), Object.keys(FIXTURES).sort(), '目录里不得残留清单外的夹具')
})

test('夹具输入里的 TaskListRow / RoomListRow 是合法的契约值（orkest-go 用同一个 DTO 解码）', () => {
  const schema = contractSchemaOf(join(REPO_ROOT, 'packages/core-service/tests'), CONTRACT_IMPORTS, [{ name: 'TaskListRow', type: 'T.TaskListRow' }, { name: 'RoomListRow', type: 'T.RoomListRow' }])
  for (const row of TASK_ROWS) assert.deepEqual(schemaErrors(row, { $ref: '#/$defs/TaskListRow' }, schema), [], row.taskId)
  for (const row of ROOM_ROWS) assert.deepEqual(schemaErrors(row, { $ref: '#/$defs/RoomListRow' }, schema), [], row.roomId)
})

test('覆盖点名的分支：任务面分节与归档、会话面四种归档原因与计数、dsh 判定、行菜单、额度七种读数', () => {
  const task = casesOf('task-rail.json').map(c => c.output as { archiveHeader?: string; sections: { key: string; rows: unknown[] }[] })
  assert.deepEqual(task[0]!.sections.map(s => s.key), ['pinned', 'project:prj_alpha', 'project:prj_beta', 'tasks'])
  assert.equal(task[3]!.archiveHeader, '归档任务 · 2')
  const thread = casesOf('thread-rail.json').map(c => c.output as { model: { sections: { rows: { key: string; archiveReason?: string }[] }[] }; counts: unknown })
  const reasons = new Set(thread.flatMap(t => t.model.sections.flatMap(s => s.rows.map(r => r.archiveReason)).filter(r => r !== undefined)))
  assert.deepEqual([...reasons].sort(), ['both', 'native', 'room', 'task'])
  const soloKeys = thread[0]!.model.sections.flatMap(s => s.rows.map(r => r.key))
  for (const hidden of ['ses_member', 'n_sub', 'n_blank', 'n_archived', 'n_late']) assert.equal(soloKeys.includes(hidden), false, `${hidden} 不该列出`)
  assert.ok(soloKeys.includes('n_pinned') && soloKeys.includes('rom_s1'))
  assert.deepEqual(thread[8]!.model.sections.flatMap(s => s.rows.filter(r => r.key.startsWith('n_'))), [], '清单读取中不列 dsh 会话')
  assert.deepEqual(thread[0]!.counts, { solo: 4, task: 4 })
  const quota = casesOf('format.json').filter(c => (c.input as { fn: string }).fn === 'quotaOf').map(c => c.output as { state: string; text: string })
  assert.deepEqual(quota.map(q => q.text).slice(0, 8), ['离线', '离线 · 未登录', '状态未知', '—', '—', '∞', '5H:42%(20:00)', '5H:12%(21:00) 7D:100%(9/25 20:00)'])
  const menus = casesOf('row-menu.json').filter(c => (c.input as { fn: string }).fn === 'rowMenuOf').map(c => (c.output as { label: string }[]).map(e => e.label))
  assert.deepEqual(menus[0], ['取消置顶', '打标签…', '重命名', '归档…', '删除…'])
  assert.equal(menus[2]![3], '恢复', '已归档的任务给「恢复」')
})

test('F044 T046：专用工作区判定——profileDir 缺省一个都不排除，工作区基线未到只按 cwd 判', () => {
  const byName = new Map(casesOf('host-terminal-workspace.json').map(c => [c.name, c.output]))
  const out = (prefix: string): unknown => [...byName].find(([n]) => n.startsWith(prefix))?.[1]
  assert.deepEqual([...byName].filter(([n]) => n.startsWith('hostTerminalPathOf')).map(([, o]) => o), Array(3).fill('/fixture/dsh-home/profiles/orkest/orkest/host-terminal'))
  assert.equal(out('isHostTerminalSession h_ws：所在工作区就是专用工作区'), true)
  assert.equal(out('isHostTerminalSession h_moved：所在工作区是专用工作区'), true)
  assert.equal(out('isHostTerminalSession h_prefix'), false)
  assert.equal(out('isHostTerminalSession h_ws：profileDir 缺省'), false, 'profileDir 缺省恒为 false')
  assert.equal(out('isHostTerminalSession h_ws：工作区基线未到'), true, '基线未到按 cwd')
  assert.equal(out('isHostTerminalSession h_moved：工作区基线未到'), false, '基线未到、cwd 在别处')
  const ids = (prefix: string): string[] => (out(prefix) as { id: string }[]).map(r => r.id)
  assert.deepEqual(ids('nativeRowsOf 带 profileDir：'), ['h_prefix', 'n_plain'])
  assert.deepEqual(ids('nativeRowsOf profileDir 缺省'), ['h_ws', 'h_moved', 'h_prefix', 'n_plain'])
  assert.deepEqual(ids('nativeRowsOf 工作区基线未到'), ['h_moved', 'h_prefix', 'n_plain'])
  assert.deepEqual(ids('nativeRowsOf 带 profileDir、归档视图'), ['h_prefix', 'n_plain'])
})

test('比对有牙（反证）：内存里删掉一个输出字段、改一条文案，比对即报差异路径；不改入库文件', () => {
  const fixture = structuredClone({ timeZone: 'Asia/Shanghai', now: NOW, ...FIXTURES['row-menu.json']! }) as unknown as { cases: { output: { label?: string; disabledReason?: string }[] }[] }
  assert.deepEqual(diffAgainstStored('web/row-menu.json', fixture), [])
  delete fixture.cases[0]!.output[1]!.disabledReason
  fixture.cases[0]!.output[0]!.label = '置顶'
  const reported = diffAgainstStored('web/row-menu.json', fixture)
  assert.ok(reported.includes('- /cases/0/output/1/disabledReason') && reported.includes('~ /cases/0/output/0/label'), reported.join('\n'))
})
