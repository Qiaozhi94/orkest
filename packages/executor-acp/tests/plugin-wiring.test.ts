/**
 * F047-QA-004：ACP 族插件共用装配（原 OpenCode / dsh 原生 / agy 各一份拷贝）——spawn 记账、限时回收、profile 数据根。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { disposeWithinBudget, profileDataDirOf, trackedSpawn } from '../src/plugin-wiring.ts'
import type { AcpProcessLike } from '../src/types.ts'

function fakeProc(): AcpProcessLike & { terminated: number; exitNow(): void } {
  let resolveExit: (v: { code: number | null }) => void = () => undefined
  const exit = new Promise<{ code: number | null }>(r => { resolveExit = r })
  const p = {
    terminated: 0,
    exit,
    exitNow: () => { resolveExit({ code: 0 }) },
    terminate: async () => { p.terminated += 1; resolveExit({ code: null }) },
  }
  return p as unknown as AcpProcessLike & { terminated: number; exitNow(): void }
}

test('trackedSpawn：拉起即记、已退出的不再回收；disposeProcesses 只回收还活着的；env 缺省不传键', async () => {
  const procs: ReturnType<typeof fakeProc>[] = []
  const specs: unknown[] = []
  const { spawn, disposeProcesses } = trackedSpawn(spec => { specs.push(spec); const p = fakeProc(); procs.push(p); return p })
  spawn({ argv: ['agy', 'acp'], cwd: '/w' })
  spawn({ argv: ['agy', 'acp'], cwd: '/w', env: { A: '1' } })
  assert.deepEqual(specs, [{ argv: ['agy', 'acp'], cwd: '/w' }, { argv: ['agy', 'acp'], cwd: '/w', env: { A: '1' } }])
  procs[0]!.exitNow()
  await new Promise(r => setImmediate(r))
  await disposeProcesses()
  assert.equal(procs[0]!.terminated, 0, '已退出的不回收')
  assert.equal(procs[1]!.terminated, 1, '活着的回收')
})

test('disposeWithinBudget：回收卡住时到上限即返回（只放弃等待）', async () => {
  const started = Date.now()
  await disposeWithinBudget(() => new Promise<void>(() => undefined), 50)
  assert.ok(Date.now() - started < 1000)
  let done = false
  await disposeWithinBudget(async () => { done = true }, 50)
  assert.equal(done, true)
})

test('profileDataDirOf：只认非空字符串的 profileContext.dir，否则 undefined（不退回别的目录）', () => {
  const ctx = (v: unknown) => ({ get: () => v as never })
  assert.equal(profileDataDirOf(ctx({ dir: '/p' })), '/p')
  assert.equal(profileDataDirOf(ctx({ dir: '' })), undefined)
  assert.equal(profileDataDirOf(ctx(undefined)), undefined)
  assert.equal(profileDataDirOf(ctx({ dir: 1 })), undefined)
})
