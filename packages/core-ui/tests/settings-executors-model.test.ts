/**
 * F013 T020（`FR-005`、`AC-005`；design §2 / §3 / §6「执行器」；文档检视 F013-DOC-008 / 012）——「执行器」设置页。
 *
 * - 字段清单与各包 `Config` schema 一致：页面上的可写字段 = 该包 volatile 字段（runner 的 `cliPaths` 在执行器组里并列）；
 *   只读目录 = 非 volatile 的 `configRoot` / `sessionDbRoot`，标签与各执行器 `effectiveConfig` 一致；
 * - 页内按在服务的命名空间增减分组，顺序固定（共享层与本机运行时在前）；
 * - 路径：runner 的优先，写明哪一项生效；留空即清除；数字字段非数字不写；
 * - 页面只在任一执行器命名空间在服务时注册（order 31）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  EXECUTORS_COPY, EXECUTORS_SECTION, EXECUTOR_GROUPS, EXECUTOR_NAMESPACES, RUNNER_NS, SHARED_NS,
  fieldTextOf, fieldWriteOf, pathPrecedenceOf, readonlyValueOf, runnerPathOf, servedGroupsOf,
} from '../src/client/settings/executors-model.ts'
import { installSettingsSections } from '../src/client/settings/install-settings.ts'
import type { SettingsScope } from '../src/client/settings/install-settings.ts'

type Dict = Record<string, { readonly type?: string; readonly meta?: { readonly volatile?: boolean } }>
const SCHEMAS: Readonly<Record<string, string>> = {
  [RUNNER_NS]: '../../runner-local/src/config.ts',
  [SHARED_NS]: '../../executor-shared/src/config.ts',
  'orkest-executor-codex': '../../executor-codex/src/index.ts',
  'orkest-executor-claude-code': '../../executor-claude-code/src/index.ts',
  'orkest-executor-opencode': '../../executor-opencode/src/index.ts',
  'orkest-executor-zcode': '../../executor-zcode/src/index.ts',
  // F041：dsh 原生成员执行器随 Core 装载，`dshBin` 是 volatile（下一次探测 / 拉起生效）；它不经 runner 的 cliPaths。
  'orkest-executor-dsh-native': '../../executor-dsh-native/src/index.ts',
  // F047：agy 执行器；私有目录是推导值（derived），不是配置项。
  'orkest-executor-agy': '../../executor-agy/src/index.ts',
}
const dictOf = async (ns: string): Promise<Dict> => ((await import(SCHEMAS[ns] as string)) as { Config: { dict: Dict } }).Config.dict

test('字段清单与各包 Config 一致：可写 = volatile 字段（runner 的 cliPaths 并进执行器组），只读 = 目录字段', async () => {
  assert.deepEqual([...EXECUTOR_NAMESPACES].sort(), Object.keys(SCHEMAS).sort())
  for (const group of EXECUTOR_GROUPS) {
    const dict = await dictOf(group.ns)
    const volatile = Object.entries(dict).filter(([, v]) => v.meta?.volatile === true).map(([k]) => k).sort()
    const expected = group.ns === RUNNER_NS ? volatile.filter(k => k !== 'cliPaths') : volatile
    assert.deepEqual(group.fields.map(f => f.key).sort(), expected, `${group.ns} 的可写字段`)
    for (const r of group.readonly) {
      if (r.derived === true) assert.equal(dict[r.key], undefined, `${group.ns}.${r.key} 是推导值，不得同时是配置项`)
      else assert.ok(dict[r.key] !== undefined && dict[r.key]?.meta?.volatile !== true, `${group.ns}.${r.key} 存在且非 volatile`)
    }
  }
  const runner = await dictOf(RUNNER_NS)
  assert.equal(runner['cliPaths']?.meta?.volatile, true, 'runner 的 cliPaths 整体 volatile（写入路径 cliPaths.<id> 在它下面）')
  assert.deepEqual(EXECUTOR_GROUPS.filter(g => g.fields.some(f => f.cliPath === true)).map(g => g.executorId), ['codex', 'claude-code', 'opencode', 'zcode', 'agy'])
})

test('只读目录的标签与各执行器 effectiveConfig 的标签一致', () => {
  for (const group of EXECUTOR_GROUPS) {
    if (group.readonly.length === 0) continue
    const src = readFileSync(new URL(SCHEMAS[group.ns] as string, import.meta.url), 'utf8')
    for (const r of group.readonly) assert.ok(src.includes(`label: '${r.label}'`), `${group.ns} effectiveConfig 里有「${r.label}」`)
  }
  const executors = [{ executorId: 'zcode', effectiveConfig: [{ label: '私有会话库目录', value: '/d/zcode' }] }]
  assert.equal(readonlyValueOf(executors, 'zcode', '私有会话库目录'), '/d/zcode')
  assert.equal(readonlyValueOf(executors, 'opencode', '私有配置目录'), undefined)
})

test('分组按在服务的命名空间增减，顺序固定：共享层、本机运行时、Codex、Claude Code、OpenCode、zcode、dsh 原生', () => {
  assert.deepEqual(servedGroupsOf(new Set(['orkest-executor-zcode', SHARED_NS, 'orkest-executor-codex', 'other'])).map(g => g.title), ['共享层', 'Codex', 'zcode'])
  assert.deepEqual(servedGroupsOf(new Set(['orkest-executor-dsh-native', SHARED_NS, RUNNER_NS])).map(g => g.title), ['共享层', '本机运行时', 'dsh'])
  assert.deepEqual(servedGroupsOf(new Set()), [])
})

test('路径：runner 的优先；只设执行器自己的生效；都没设按环境变量与 PATH', () => {
  assert.equal(runnerPathOf({ cliPaths: { codex: '/opt/codex' } }, 'codex'), '/opt/codex')
  assert.equal(runnerPathOf({ cliPaths: { codex: 1 } }, 'codex'), '')
  assert.equal(runnerPathOf(undefined, 'zcode'), '')
  assert.equal(pathPrecedenceOf('/opt/codex', '/usr/bin/codex'), 'runner')
  assert.equal(pathPrecedenceOf(' ', '/usr/bin/codex'), 'own')
  assert.equal(pathPrecedenceOf('', ''), 'auto')
  assert.match(EXECUTORS_COPY.precedence.runner, /执行器自己的路径此时不起作用/u)
})

test('写入：没变不写；留空清除；数字字段非数字写明不写、数字按数写；runner 路径写 cliPaths.<id>', () => {
  assert.deepEqual(fieldWriteOf(SHARED_NS, ['idleRecycleMinutes'], 'number', ' 15 ', '15', 2), { kind: 'none' })
  assert.deepEqual(fieldWriteOf(SHARED_NS, ['idleRecycleMinutes'], 'number', '5', '15', 2), { kind: 'write', write: { ns: SHARED_NS, path: ['idleRecycleMinutes'], value: 5, revision: 2 } })
  assert.deepEqual(fieldWriteOf(SHARED_NS, ['idleRecycleMinutes'], 'number', 'abc', '15', 2), { kind: 'invalid', text: EXECUTORS_COPY.numberInvalid })
  assert.deepEqual(fieldWriteOf(SHARED_NS, ['probeTimeoutMs'], 'number', '', '3000', 2), { kind: 'write', write: { ns: SHARED_NS, path: ['probeTimeoutMs'], value: undefined, revision: 2 } })
  assert.deepEqual(fieldWriteOf(RUNNER_NS, ['cliPaths', 'codex'], 'text', ' /opt/codex ', '', 4), { kind: 'write', write: { ns: RUNNER_NS, path: ['cliPaths', 'codex'], value: '/opt/codex', revision: 4 } })
  assert.equal(fieldTextOf({ idleRecycleMinutes: 0 }, 'idleRecycleMinutes'), '0')
  assert.equal(fieldTextOf({ cliPath: '/x' }, 'cliPath'), '/x')
  assert.equal(fieldTextOf({}, 'cliPath'), '')
})

test('注册：任一执行器命名空间在服务即登记「执行器」页（order 31，排在「任务与协作」之后）', () => {
  const registered: string[] = []
  const watches: { ns: readonly string[]; register: (s: ReadonlySet<string>) => () => void }[] = []
  const scope: SettingsScope = {
    slots: { inject: (_k: string, cb: () => unknown) => cb() as () => void, register: (o: never) => { const r = o as { name: string; id: string; order: number }; if (r.name !== 'settings.section') return () => undefined; registered.push(`${r.id}@${String(r.order)}`); return () => { registered.splice(registered.indexOf(r.id), 1) } } } as never,
    configForms: { get: () => ({ getSnapshot: () => ({ status: 'loading', value: undefined, revision: undefined, writable: false }), subscribe: () => () => undefined }), describe: () => ({ getSnapshot: () => ({}), subscribe: () => () => undefined, ensure: async () => undefined }), whileServed: (ns, register) => { watches.push({ ns, register }); return () => undefined } },
    remote: { settings: { mutate: async () => ({ ok: true, value: {} }) } },
  }
  installSettingsSections(scope, { connection: { get: () => undefined, subscribe: () => () => undefined } as never, sections: { collab: () => 'C', executors: () => 'E', repos: () => 'R', about: () => 'A', rowConfig: () => 'Row' }, openPluginBundle: () => true, selectOrkest: () => undefined })
  const executors = watches.find(w => w.ns.includes(SHARED_NS))
  assert.deepEqual(executors?.ns, EXECUTOR_NAMESPACES)
  executors?.register(new Set(['orkest-executor-codex']))
  assert.deepEqual(registered, [`${EXECUTORS_SECTION.id}@31`])
})

test('F041：dsh 原生组——dsh 入口（dshBin）可写、不并列 runner 路径（不经 runner 的 cliPaths）、留空清除', () => {
  const group = EXECUTOR_GROUPS.find(g => g.ns === 'orkest-executor-dsh-native')
  assert.equal(group?.executorId, 'dsh-native')
  assert.deepEqual(group?.fields.map(f => [f.key, f.kind, f.cliPath ?? false]), [['dshBin', 'text', false]])
  assert.match(group?.fields[0]?.placeholder ?? '', /DSH_BIN/u)
  assert.deepEqual(fieldWriteOf('orkest-executor-dsh-native', ['dshBin'], 'text', '', '/opt/dsh/bin.js', 1), { kind: 'write', write: { ns: 'orkest-executor-dsh-native', path: ['dshBin'], value: undefined, revision: 1 } })
})
