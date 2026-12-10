/**
 * F013 T009（`FR-005`、`IR-003`；design §3 表；文档检视 F013-DOC-012 / 026）—— 本机运行时的配置可在设置里改、改了现读。
 *
 * - `Config` 是 Schemastery 声明：`cliPaths` 整个字段为 volatile（`Record` 只能整体 volatile，写入路径 `cliPaths.<id>` 才在它下面），
 *   `defaultTimeoutMs` 为 volatile；`runtimeId` 非 volatile；
 * - 探测现读 `cliPaths`：改了之后下一次探测用新路径（它优先于执行器自己的路径与 PATH，`detect.ts:45`）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

import { cliPathsOf, Config, defaultTimeoutOf } from '../src/config.ts'
import { LocalRunnerService } from '../src/service.ts'
import type { CliSpec } from '../src/index.ts'

test('Config：cliPaths / defaultTimeoutMs 为 volatile，缺省同现状；坏值当场被拒', () => {
  const empty = Config({})
  assert.deepEqual(cliPathsOf(empty), {})
  assert.equal(defaultTimeoutOf(empty), undefined, '未设置 = runner 自己的缺省')
  const set = Config({ cliPaths: { codex: '/opt/codex' }, defaultTimeoutMs: 5000 } as never)
  assert.equal(typeof (set.cliPaths as { get?: unknown }).get, 'function', 'cliPaths 整体 volatile')
  assert.equal(typeof (set.defaultTimeoutMs as { get?: unknown }).get, 'function')
  assert.deepEqual(cliPathsOf(set), { codex: '/opt/codex' })
  assert.equal(defaultTimeoutOf(set), 5000)
  assert.throws(() => Config({ cliPaths: { codex: 1 } } as never))
  assert.throws(() => Config({ defaultTimeoutMs: 0 } as never))
  assert.deepEqual(cliPathsOf({ cliPaths: { x: '/y' } } as never), { x: '/y' }, '未经 schema 的普通对象照样读')
})

test('探测现读 cliPaths：改了之后下一次探测用新路径；指向不存在的文件即不可用并写明路径，不退回旧路径', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f013-runner-'))
  const fake = (name: string, version: string): string => {
    const p = join(dir, name)
    writeFileSync(p, `#!/bin/sh\necho "${version}"\n`)
    chmodSync(p, 0o755)
    return p
  }
  const a = fake('cli-a', '1.2.0')
  const b = fake('cli-b', '1.3.0')
  let paths: Record<string, string> = { 'fake-cli': a }
  const ctx = new Context()
  new LocalSubprocessRuntime(ctx)
  const service = new LocalRunnerService(ctx, { cliPaths: { get: () => paths } } as never)
  const spec: CliSpec = { executorId: 'fake-cli', binEnv: 'ORKEST_F013_FAKE_CLI_UNSET', binNames: ['orkest-fake-cli-not-installed-f013'], versionArgs: ['--version'], verifiedRange: '>=1.0.0 <2.0.0' }
  try {
    assert.equal(service.cliPathOverride('fake-cli'), a, 'cliPathOverride 现读 cliPaths')
    assert.equal(service.cliPathOverride('other'), undefined)
    const first = await service.detect(spec)
    assert.equal(first.path, a)
    assert.equal(first.version, '1.2.0')
    paths = { 'fake-cli': b }
    const second = await service.detect(spec)
    assert.equal(second.path, b, '下一次探测用新路径')
    assert.equal(second.version, '1.3.0')
    paths = { 'fake-cli': join(dir, 'gone') }
    const third = await service.detect(spec)
    assert.equal(third.state, 'offline')
    assert.match(JSON.stringify(third), /gone/u, '写明路径')
  } finally {
    await service.disposeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})
