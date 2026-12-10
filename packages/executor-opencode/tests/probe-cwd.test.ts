/**
 * F040-CODE-015 —— 深度探测的工作目录：没有私有配置根目录就不探测（不退回共享的 /tmp 固定名）；有根目录时放在根目录下的 `.probe`
 * （0700、属主是自己、不是链接），且不被根目录的「陌生条目」检查误判。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PROBE_DIR, createOpencodeAdapter, ensureProbeDir, memoryEffortStore } from '../src/index.ts'
import { effortAgent } from './support/effort-fixture.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('F040-CODE-015：没有 configRoot → 不探测、不拉起进程，原因写明', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => { effortAgent(proc, 1) }
  const { adapter } = createOpencodeAdapter({ runner, effortStore: Promise.resolve(memoryEffortStore()) })
  await adapter.probe()
  const result = await adapter.refreshModelEfforts()
  assert.equal(result.status, 'failed')
  assert.match(result.reason ?? '', /没有私有配置目录/u)
  assert.equal(runner.spawns.length, 0)
})

test('F040-CODE-015：有 configRoot → 工作目录是根目录下的 .probe（0700）', async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'f040-probe-cwd-')), 'opencode-config')
  const runner = new FakeRunner()
  runner.onSpawn = proc => { effortAgent(proc, 1) }
  const { adapter } = createOpencodeAdapter({ runner, configRoot: root, effortStore: Promise.resolve(memoryEffortStore()) })
  await adapter.probe()
  const result = await adapter.refreshModelEfforts()
  assert.equal(result.status, 'done')
  assert.equal(runner.spawns[0]?.cwd, join(root, PROBE_DIR))
  assert.equal(statSync(join(root, PROBE_DIR)).mode & 0o777, 0o700)
})

test('F040-CODE-015：.probe 是符号链接 → 拒绝使用', async () => {
  const base = mkdtempSync(join(tmpdir(), 'f040-probe-link-'))
  mkdirSync(join(base, 'elsewhere'))
  symlinkSync(join(base, 'elsewhere'), join(base, PROBE_DIR))
  await assert.rejects(ensureProbeDir(join(base, PROBE_DIR)), /不是普通目录/u)
})
