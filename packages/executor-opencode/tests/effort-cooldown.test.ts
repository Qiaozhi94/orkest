/**
 * F040-CODE-008 —— 深度自动读取的退避：读失败的模型（按 `<主版本>:<模型>`）冷却 10 分钟，期间每次 probe 不再为它拉起探测进程；
 * 整轮失败同样冷却；冷却过后再读；手动「重新读取」不受冷却限制。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EFFORT_AUTOREAD_COOLDOWN_MS, EffortDirectory, memoryEffortStore } from '../src/index.ts'
import type { ProbeLaunch } from '../src/index.ts'
import { effortAgent } from './support/effort-fixture.ts'
import { FakeRunner } from './support/fake-runner.ts'

const BAD = 'opencode-go/glm-5.3'
const launch = async (): Promise<ProbeLaunch> => ({ major: 2, binary: '/bin/opencode', argv: ['/bin/opencode', 'acp'], env: {}, cwd: '/tmp/orkest-opencode-probe-test' })

function setup(failAll = false) {
  let now = 1_000_000
  const runner = new FakeRunner()
  runner.onSpawn = proc => {
    effortAgent(proc, 2)
    if (failAll) proc.handlers.set('session/new', () => ({ __error: { code: -32000, message: 'provider not connected' } }))
    else {
      const ok = proc.handlers.get('session/set_config_option')!
      proc.handlers.set('session/set_config_option', message => ((message.params as { value: string }).value === BAD ? { __error: { code: -32000, message: 'model rejected' } } : ok(message)))
    }
  }
  const directory = new EffortDirectory({ runner, store: Promise.resolve(memoryEffortStore()), log: () => undefined, now: () => now })
  return { runner, directory, advance: (ms: number) => { now += ms } }
}
const target = { major: 2 as const, models: ['opencode-go/deepseek-v4.1-flash', BAD], launch }

test('F040-CODE-008：读失败的模型冷却期内不再自动拉起探测；冷却过后再读', async () => {
  const { runner, directory, advance } = setup()
  await directory.autoRead(target)
  assert.equal(runner.spawns.length, 1)
  await directory.autoRead(target)
  await directory.autoRead(target)
  assert.equal(runner.spawns.length, 1, '冷却期内两次 probe 都不拉起')
  advance(EFFORT_AUTOREAD_COOLDOWN_MS + 1)
  await directory.autoRead(target)
  assert.equal(runner.spawns.length, 2, '冷却过后再读一次')
})

test('F040-CODE-008：整轮失败（session/new 就失败）同样冷却；手动重新读取不受冷却限制', async () => {
  const { runner, directory } = setup(true)
  await directory.autoRead(target)
  await directory.autoRead(target)
  assert.equal(runner.spawns.length, 1)
  await directory.refresh(target)
  assert.equal(runner.spawns.length, 2, '手动重读照常拉起')
})
