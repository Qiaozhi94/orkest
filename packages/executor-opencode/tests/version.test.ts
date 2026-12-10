/**
 * F040 T004 / FR-001 / AC-001 —— 已验证范围按主版本分开；不支持的版本不可用并写明版本；拉起参数随主版本分支。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { ACP_ARGS_V1, OpencodeProfile, VERIFIED_RANGES, judgeVersion } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('F040 T004 / F040-CODE-012：缺省范围 1.x >=1.18.34 <2.0.0、2.x >=2.0.32 <2.3.0（只覆盖实测过的小版本：2.0.32、2.1.1、2.2.5——BUG-20261110002）', () => {
  assert.deepEqual(VERIFIED_RANGES, { 1: '>=1.18.34 <2.0.0', 2: '>=2.0.32 <2.3.0' })
})

test('F040-CODE-012：2.x 超出已验证小版本（2.3.0 / 2.9.1）→ 照常可用，但告警「超出已验证范围」；实测过的 2.1.1 / 2.2.5 不告警', () => {
  for (const v of ['2.1.1', '2.2.5']) {
    const verified = judgeVersion(v)
    assert.equal(verified.ok && verified.warning, undefined, v)
  }
  for (const version of ['2.3.0', '2.9.1']) {
    const verdict = judgeVersion(version)
    assert.equal(verdict.ok && verdict.major, 2, version)
    assert.match(verdict.ok ? verdict.warning ?? '' : '', /超出已验证范围 >=2\.0\.32 <2\.3\.0/u, version)
  }
})

test('F040 T004：边界——1.18.33 / 2.0.31 / 3.0.0 / 读不出不可用并写明版本；1.18.34 / 1.99.0 / 2.0.32 可用并给出主版本', () => {
  for (const [version, major] of [['1.18.34', 1], ['1.99.0', 1], ['2.0.32', 2], ['2.0.99', 2]] as const) {
    const verdict = judgeVersion(version)
    assert.equal(verdict.ok, true, version)
    assert.equal(verdict.ok && verdict.major, major, version)
    assert.equal(verdict.ok && verdict.warning, undefined, version)
  }
  for (const version of ['1.18.33', '2.0.31', '3.0.0', '0.9.0']) {
    const verdict = judgeVersion(version)
    assert.equal(verdict.ok, false, version)
    assert.match(verdict.ok ? '' : verdict.reason, new RegExp(`不支持的 OpenCode 版本 ${version.replace(/\./gu, '\\.')}`, 'u'))
  }
  for (const version of [undefined, 'garbage']) {
    const verdict = judgeVersion(version)
    assert.equal(verdict.ok, false)
    assert.match(verdict.ok ? '' : verdict.reason, /读不出 OpenCode 版本/u)
  }
})

test('F040 T004：插件配置 verifiedRange 只覆盖同主版本的那一档；写不出下界即忽略并告警', () => {
  // 旧配置（F007 时代的 1.x 区间）：放宽 1.x 下限，不影响 2.x
  assert.equal(judgeVersion('1.18.31', '>=1.18.31 <1.19.0').ok, true)
  const above = judgeVersion('1.19.2', '>=1.18.31 <1.19.0')
  assert.equal(above.ok && above.major, 1)
  assert.match(above.ok ? above.warning ?? '' : '', /超出已验证范围 >=1\.18\.31 <1\.19\.0/u)
  assert.equal(judgeVersion('2.0.32', '>=1.18.31 <1.19.0').ok, true)
  // 收紧 2.x：1.x 不受影响
  assert.equal(judgeVersion('2.0.32', '>=2.1.0 <3.0.0').ok, false)
  assert.equal(judgeVersion('1.18.34', '>=2.1.0 <3.0.0').ok, true)
  // 写错：忽略、按缺省、带告警
  const bad = judgeVersion('2.0.32', 'whatever')
  assert.equal(bad.ok, true)
  assert.match(bad.ok ? bad.warning ?? '' : '', /verifiedRange「whatever」.*已忽略/u)
  assert.equal(judgeVersion('1.18.33', '>=1.2.3 bogus').ok, false, '写错的范围不得放宽下限')
})

test('F040 T004：低于下限 → probe 离线、类别 incompatible_version、写明版本；拉起同样拒绝', async () => {
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, version: '1.18.33' }
  const profile = new OpencodeProfile({ runner })
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /^incompatible_version：不支持的 OpenCode 版本 1\.18\.33/u)
  assert.equal(runner.runs.length, 0, '不支持的版本不跑 auth list / models / agent list')
  await assert.rejects(profile.prepareLaunch({ workspace: '/w' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'incompatible_version')
    assert.match(error.message, /不支持的 OpenCode 版本 1\.18\.33/u)
    return true
  })
})

test('F040 T004：3.x → 不可用', async () => {
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, version: '3.0.0' }
  const probe = await new OpencodeProfile({ runner }).probe()
  assert.equal(probe.state, 'offline')
  assert.match(probe.offlineReason ?? '', /不支持的 OpenCode 版本 3\.0\.0/u)
})

test('F040 T004：1.x 拉起参数不变（acp --pure --hostname 127.0.0.1）', async () => {
  const runner = new FakeRunner()
  const plan = await new OpencodeProfile({ runner }).prepareLaunch({ workspace: '/w' })
  assert.deepEqual(plan.argv.slice(1), [...ACP_ARGS_V1])
  assert.deepEqual([...ACP_ARGS_V1], ['acp', '--pure', '--hostname', '127.0.0.1'])
})

// ── T020：拉起时识别「参数不被认 / 版本不符」——立即失败、作废检测缓存、同一派工不重试 ──

import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { HANG, drain, waitFor } from '../../executor-acp/tests/support/fake-agent.ts'
import { createOpencodeAdapter } from '../src/index.ts'

const OPEN = { executionId: 'e1', workspace: '/w', prompt: 'hi' }

test('F040 T020：按 1.x 拉起、进程打印帮助即退出（stderr: Unrecognized flag）→ 立即 incompatible_version、作废判定并后台重测，不重试', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => {
    proc.handlers.set('initialize', () => HANG)
    queueMicrotask(() => {
      proc.err('ERRORS')
      proc.err('  Unrecognized flag: --pure in command opencode acp')
      proc.die(1)
    })
  }
  const { adapter } = createOpencodeAdapter({ runner })
  await adapter.probe()
  const detects = runner.detectSpecs.length
  runner.detection = { ...runner.detection, version: '2.0.32' }
  const started = Date.now()
  const events = drain((await adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'error'), 2000)
  assert.ok(Date.now() - started < 2000, '不等握手超时')
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'incompatible_version')
  assert.match(error.message, /OpenCode 版本已变化（按 1\.x 的拉起参数不被认：Unrecognized flag: --pure.*），已重新识别，请重新派工/u)
  await waitFor(() => runner.detectSpecs.length > detects)
  assert.equal(runner.spawns.length, 1, '同一派工不重试')
})

test('F040 T020：按 1.x 拉起、握手回执 agentInfo.version 是 2.x（缓存内被升级且仍认参数）→ incompatible_version、不建会话、作废判定', async () => {
  const runner = new FakeRunner()
  runner.onSpawn = proc => { proc.handlers.set('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'OpenCode', version: '2.0.32' } })) }
  const { adapter } = createOpencodeAdapter({ runner })
  await adapter.probe()
  const detects = runner.detectSpecs.length
  const events = drain((await adapter.open(OPEN)).events)
  await waitFor(() => events.some(e => e.kind === 'error'))
  const error = events.find(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'incompatible_version')
  assert.match(error.message, /按 1\.x 拉起，实际是 2\.0\.32/u)
  assert.equal(runner.spawns[0]!.proc.requests('session/new').length, 0)
  await waitFor(() => runner.detectSpecs.length > detects)
})

test('F040 T020：载体文件变了（升级换掉二进制）→ 60 s 缓存内也重测；没变则复用', async () => {
  const bin = join(mkdtempSync(join(tmpdir(), 'f040-bin-')), 'opencode')
  writeFileSync(bin, 'v1')
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, path: bin }
  const profile = new OpencodeProfile({ runner })
  await profile.prepareLaunch({ workspace: '/w' })
  await profile.prepareLaunch({ workspace: '/w' })
  assert.equal(runner.detectSpecs.length, 1, '没变：复用')
  writeFileSync(bin, 'v2-longer')
  const later = new Date(Date.now() + 5000)
  utimesSync(bin, later, later)
  await profile.prepareLaunch({ workspace: '/w' })
  assert.equal(runner.detectSpecs.length, 2, '变了：重测')
})

test('F040-CODE-023：检测到的是脚本 shim（#!）——缓存期内底层换了版本：拉起前 --version 核对出不一致即重新检测，按新版本拉起', async () => {
  const { writeFileSync: write } = await import('node:fs')
  const shim = join(mkdtempSync(join(tmpdir(), 'f040-shim-')), 'opencode')
  write(shim, '#!/bin/sh\nexec /opt/real/opencode "$@"\n')
  const runner = new FakeRunner()
  runner.detection = { ...runner.detection, path: shim, version: '1.18.35' }
  const { adapter } = createOpencodeAdapter({ runner })
  await adapter.probe()
  const detects = runner.detectSpecs.length
  runner.detection = { ...runner.detection, version: '2.0.32' } // shim 文件本身没变
  // 按 2.x 拉起需要私有配置目录（这里没给）——拉起本身失败无妨，要看的是拉起前有没有核对并重新检测
  await adapter.open({ executionId: 'e', workspace: '/w', prompt: 'hi' }).then(session => session.dispose(), () => undefined)
  assert.ok(runner.detectSpecs.length > detects, '核对出版本不一致后重新检测')
  assert.ok(runner.runs.some(r => r.argv[0] === shim && r.argv[1] === '--version'), '拉起前做了 --version 核对')
})
