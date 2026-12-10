/**
 * F040 T010 / FR-006 / IR-001 —— OpenCode 适配器的「重新读取深度」：读全部或一个模型；读取中再调用合并到同一次；
 * 模型不在目录里 / 执行器不可用 → failed 带原因；成功后 runtimeInfo 的 modelEfforts 刷新。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createOpencodeAdapter, memoryEffortStore } from '../src/index.ts'
import { effortAgent } from './support/effort-fixture.ts'
import { FakeRunner } from './support/fake-runner.ts'

function adapterOf(version = '1.18.35'): { runner: FakeRunner; adapter: ReturnType<typeof createOpencodeAdapter>['adapter'] } {
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, version }
  runner.onSpawn = proc => { effortAgent(proc, 1) }
  // F040-CODE-015：深度探测需要私有配置根目录（探测工作目录在它下面）。
  const configRoot = join(mkdtempSync(join(tmpdir(), 'f040-refresh-')), 'opencode-config')
  return { runner, adapter: createOpencodeAdapter({ runner, configRoot, effortStore: Promise.resolve(memoryEffortStore()), log: () => undefined }).adapter }
}

test('F040 T010：重读一个模型 → 结论 done、runtimeInfo.modelEfforts 刷新（剔除 default）', async () => {
  const { adapter } = adapterOf()
  const probe = await adapter.probe()
  assert.equal('modelEfforts' in (await adapter.runtimeInfo(probe)), false)
  assert.deepEqual(await adapter.refreshModelEfforts('opencode-go/deepseek-v4.1-flash'), { status: 'done', read: 1, failed: 0 })
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.modelEfforts?.['opencode-go/deepseek-v4.1-flash'], { efforts: ['none', 'minimal', 'low', 'medium', 'high', 'max'] })
})

test('F040 T010：读取中再调用合并到同一次（一个探测进程、同一结论）', async () => {
  const { runner, adapter } = adapterOf()
  await adapter.probe()
  const [a, b] = await Promise.all([adapter.refreshModelEfforts(), adapter.refreshModelEfforts()])
  assert.equal(a, b)
  assert.equal(runner.spawns.length, 1)
})

test('F040 T010：模型不在目录里 / 执行器不可用 → failed 带原因，不起探测进程', async () => {
  const { runner, adapter } = adapterOf()
  await adapter.probe()
  assert.match((await adapter.refreshModelEfforts('nope/model')).reason ?? '', /不在 OpenCode 当前的模型目录里/u)
  const offline = adapterOf('1.18.30')
  assert.match((await offline.adapter.refreshModelEfforts()).reason ?? '', /OpenCode 不可用：.*不支持的 OpenCode 版本 1\.18\.30/u)
  assert.equal(runner.spawns.length + offline.runner.spawns.length, 0)
})
