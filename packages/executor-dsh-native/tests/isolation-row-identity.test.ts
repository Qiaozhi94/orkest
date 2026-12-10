/**
 * F041-CODE-001（代码检视 Round 1）/ FR-006 / #50 —— 拉起前核验按**行身份**比较，不按去重后的 id 集合。
 *
 * dsh 装载时根组以 `Object.fromEntries(config.map(o => [o.id, o]))` 建表（`vendor/loader/src/config/group.ts:51-53`），
 * 同 id 后一行胜出；`<DSH_HOME>/cordis.patch.yml`（home 级补丁层）只要 `insert` 一个**已有 id** 的行，真正挂上去的就是它。
 * 夹具 `member-dump-standard-home-*.yml` 是真实 dsh（F052 起 0.2.2-rc.5）在隔离 home 里按检视复现的三种 home 级补丁层 dump 出来的
 * （`spikes/dsh-native-member-probe/predev/capture-fixtures.ts` 生成，可复跑）：
 * - `bash-persistent`：`tool-bash` 换成 `@deepseek-ai/dsh-tool-bash-persistent`（两行都启用）；
 * - `approval-foreign`：`approval` 换成无关包 `@deepseek-ai/dsh-tool-todo`（配置照样是 `{policy: ask}`）；
 * - `approval-disabled`：同包 `approval` 的 disabled 行（Orkest 档位补丁打在它上面，前一行保留 base 的 `!!js` 配置）。
 * 三种都必须 fail closed，原因只写行 id（不写包名与配置值）；另以「id 唯一、包名不同」锁住 (id, name) 比较。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { configOf, createDshNativeAdapter, duplicateIdsOf, loadRowsSnapshot, parseDump } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { FakeDshRunner, dshSandbox, fixture } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const boxes: DshSandbox[] = []
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); for (const b of boxes) b.cleanup() })

/** 成员 dump 换成 `edit(本 home)` 的结果，缺省装配（真实核验）。 */
function setup(edit: (home: string, text: string) => string): { box: DshSandbox; handle: DshNativeAdapterHandle; runner: FakeDshRunner } {
  const runner = new FakeDshRunner()
  const box = dshSandbox()
  boxes.push(box)
  runner.memberDumpEdit = text => edit(box.home, text)
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { box, handle, runner }
}

const HOME_CASES: [string, string][] = [
  ['bash-persistent', 'tool-bash'],
  ['approval-foreign', 'approval'],
  ['approval-disabled', 'approval'],
]

test('home 级补丁层 insert 已有 id 的行（真实 dsh 0.2.2 dump：换包 / 换无关包 / 同包 disabled）即不可用：原因写重复的行 id，不写包名与配置值，不拉起', async () => {
  for (const [label, id] of HOME_CASES) {
    const { box, handle, runner } = setup(home => fixture(`member-dump-standard-home-${label}.yml`, home))
    const probe = await handle.profile.probe()
    assert.equal(probe.state, 'offline', label)
    assert.match(probe.offlineReason ?? '', new RegExp(`行 id 重复：${id}`, 'u'), label)
    assert.doesNotMatch(probe.offlineReason ?? '', /bash-persistent|dsh-tool-todo|dsh-user-approval|policy|ask/u, `${label}：原因不带包名与配置值`)
    assert.equal(runner.spawns.length, 0, `${label}：探测进程不拉起`)
    await assert.rejects(handle.adapter.open({ executionId: `exe_${label}`, workspace: box.workspace, prompt: 'x' }), (e: unknown) => (e as { code?: string }).code === 'protocol' && new RegExp(`行 id 重复：${id}`, 'u').test((e as Error).message), `${label}：成员拉起前核验报 protocol`)
    assert.equal(runner.spawns.length, 0, `${label}：成员进程不拉起`)
  }
})

test('启用行 id 唯一但包名与快照不同（同 id 换包）即不可用：按 (id, name) 比较，原因写行 id、不写包名', async () => {
  const { handle, runner } = setup((_home, text) => text.replace("- id: tool-bash\n  name: '@deepseek-ai/dsh-tool-bash'\n", "- id: tool-bash\n  name: '@deepseek-ai/dsh-tool-bash-persistent'\n"))
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /启用行的包名与快照.*不等：tool-bash/u)
  assert.doesNotMatch(probe.offlineReason ?? '', /bash-persistent/u)
  assert.equal(runner.spawns.length, 0)
})

test('快照为每个启用行记包名（标准 / 自动两档）；真实 dump 夹具的启用行 (id, name) 与快照逐一相等', () => {
  const snap = loadRowsSnapshot()['0.2.2-rc.5']
  assert.ok(snap)
  for (const tier of ['standard', 'auto'] as const) {
    const rows = parseDump(fixture(`member-dump-${tier}.yml`, '/h'))
    const actual = Object.fromEntries(rows.filter(r => !r.disabled).map(r => [r.id, r.name]))
    assert.deepEqual(actual, snap[tier], tier)
    assert.equal(Object.values(snap[tier]).every(name => typeof name === 'string' && name.startsWith('@deepseek-ai/')), true, `${tier}：每行都有包名`)
  }
})

test('重复 id 的判定与安全行配置只读唯一那一行：duplicateIdsOf 列出全部重复 id（含 disabled 行）；configOf 遇重复 id 即抛，不取最后一次', () => {
  const rows = parseDump(fixture('member-dump-standard-home-approval-disabled.yml', '/h'))
  assert.deepEqual(duplicateIdsOf(rows), ['approval'])
  assert.deepEqual(duplicateIdsOf(parseDump(fixture('member-dump-standard.yml', '/h'))), [])
  assert.throws(() => configOf(rows, 'approval'), /行 id 重复：approval/u)
  assert.equal(configOf(rows, 'permission').present, true)
})
