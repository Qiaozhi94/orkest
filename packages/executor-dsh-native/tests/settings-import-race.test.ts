/**
 * F041 T015 开发中补充（2026-11-10，主会话裁决 2）—— `<DSH_HOME>/settings.yaml` 一次性导入的时间差（#50 缺口）。
 *
 * 拉起前核验只在开头判一次「`settings.yaml` 不在」，`--dump-config` 要跑几秒：这期间旧版 `settings.yaml` 出现，私有成员 profile
 * 一启动就会把它导入自己（dsh `settings/src/index.ts:241-257`：第一个启动的 profile 先 `rename(settings.yaml → settings.yaml.imported)`
 * 再并入自己的补丁层）。补两道：
 * 1. dump 之后、拉起成员 / 只读探测进程**之前**再判一次 `settings.yaml` 不在（不在才拉起）；
 * 2. 拉起后复核：`settings.yaml.imported` 的**变更时间**晚于本次核验开始 = 刚有进程做了导入（可能就是成员）→ `protocol`、结束进程、
 *    原因写出文件名。导入是改名，**改名不改 mtime**（文件内容的修改时间仍是用户当初写它的时候），所以按 ctime / mtime 取晚者判，
 *    不能只看 mtime（本文件第二例用旧 mtime 复现真实改名）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { SETTINGS_PENDING_REASON, createDshNativeAdapter } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const boxes: DshSandbox[] = []
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); for (const b of boxes) b.cleanup() })

function setup() {
  const box = dshSandbox()
  boxes.push(box)
  const runner = new FakeDshRunner()
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, timeouts: { turnIdleMs: 30_000 } })
  handles.push(handle)
  return { box, handle, runner }
}

const isMemberDump = (args: readonly string[]) => args[args.indexOf('--profile') + 1]?.startsWith('orkest-member-') === true
const OLD = new Date('2020-01-01T00:00:00Z')

test('dump 期间旧版 settings.yaml 出现 → 拉起前再判一次即不拉起（成员与只读探测都是）', async () => {
  const { box, handle, runner } = setup()
  const legacy = join(box.home, 'settings.yaml')
  runner.onDump = args => { if (isMemberDump(args)) writeFileSync(legacy, 'legacy: true\n') }
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'offline', '只读探测进程也不拉起')
  assert.match(probe.offlineReason ?? '', /请先启动一次日用 Orkest/u)
  assert.equal(runner.spawns.length, 0)
  // 成员：探测通过之后，派工那次的 dump 期间出现。
  const second = setup()
  const legacy2 = join(second.box.home, 'settings.yaml')
  assert.equal((await second.handle.profile.probe()).state, 'online')
  const spawned = second.runner.spawns.length
  second.runner.onDump = args => { if (isMemberDump(args)) writeFileSync(legacy2, 'legacy: true\n') }
  await assert.rejects(
    second.handle.adapter.open({ executionId: 'exe_s', workspace: second.box.workspace, prompt: 'x' }),
    (error: Error & { code?: string }) => error.message.includes(SETTINGS_PENDING_REASON.slice(0, 30)) && error.code === 'protocol',
  )
  assert.equal(second.runner.spawns.length, spawned, '成员进程没有拉起')
  assert.equal(existsSync(legacy2), true, '只读判定：文件原样')
})

test('拉起后复核：settings.yaml.imported 的变更时间晚于核验开始（改名保留旧 mtime）→ protocol、不建会话、结束进程，原因写出文件名', async () => {
  const { box, handle, runner } = setup()
  assert.equal((await handle.profile.probe()).state, 'online')
  // 模拟成员进程启动时做了导入：先放一份旧 mtime 的 settings.yaml，进程拉起那一刻改名（dsh 的导入第一步就是 rename）。
  runner.onSpawn = () => {
    const legacy = join(box.home, 'settings.yaml')
    writeFileSync(legacy, 'legacy: true\n')
    utimesSync(legacy, OLD, OLD)
    renameSync(legacy, `${legacy}.imported`)
  }
  const session = await handle.adapter.open({ executionId: 'exe_i', workspace: box.workspace, prompt: 'x' })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = runner.spawns.at(-1)!.proc
  await waitFor(() => events.some(e => e.kind === 'error'))
  const failure = events.find(e => e.kind === 'error') as { code?: string; message?: string }
  assert.equal(failure.code, 'protocol')
  assert.match(failure.message ?? '', /settings\.yaml\.imported/u)
  assert.equal(proc.requests('session/new').length, 0, '不建会话')
  await waitFor(() => proc.terminated > 0)
})

test('早于本次核验就在的 settings.yaml.imported（以前的正常导入）不拦', async () => {
  const { box, handle, runner } = setup()
  const imported = join(box.home, 'settings.yaml.imported')
  writeFileSync(imported, 'legacy: true\n')
  utimesSync(imported, OLD, OLD)
  await delay(20)
  assert.equal((await handle.profile.probe()).state, 'online')
  const session = await handle.adapter.open({ executionId: 'exe_ok', workspace: box.workspace, prompt: 'x' })
  const events: ExecutorEvent[] = drain(session.events)
  const proc = runner.spawns.at(-1)!.proc
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.respond('session/prompt', { stopReason: 'end_turn' })
  assert.equal(events.some(e => e.kind === 'error'), false)
  await session.dispose()
})
