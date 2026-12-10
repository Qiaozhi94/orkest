/**
 * F013 T015（`IR-002`、`FR-008`、`AC-008`；design §4「coreFacts」；文档检视 F013-DOC-010 / 026）—— `orkestProjection.coreFacts()`。
 *
 * - 默认档、前缀每次现取（设置里改了，新建页下次打开就读到）；全局回退目录取配置 `workspace`；
 * - 数据位置取实际生效的配置：存储根 = Loader 里 `storage-json` 行已解析的 `root`，实例锁 = `orkestInstanceLock.path`；读不到即缺省；
 * - 构建信息：构建脚本写 `lib/build-info.json`；读不到或形状不对按 `unknown`（逐字段）；
 * - 真实插件（从 lib 装载）经 Remote 返回上面这些。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

import * as CoreStorage from '@qiaozhi/orkest-core-storage'
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

import { coreFactsOf, readBuildInfo, storageRootOf } from '../src/core-facts.ts'
import { bootRealDomain, tempRoot } from '../../core-storage/tests/support/real-domain.ts'
import { FakeExecutors } from './support/fake-executors.ts'
// @ts-expect-error 构建脚本是 .mjs，没有类型声明
import { buildInfoOf, writeBuildInfo } from '../scripts/write-build-info.mjs'

const LIB = new URL('../lib/index.js', import.meta.url)

test('readBuildInfo：文件不在 / 不是 JSON / 字段缺失或为空，逐字段按 unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'f013-build-'))
  try {
    assert.deepEqual(readBuildInfo(join(dir, 'none.json')), { version: 'unknown', commit: 'unknown' })
    writeFileSync(join(dir, 'bad.json'), '{')
    assert.deepEqual(readBuildInfo(join(dir, 'bad.json')), { version: 'unknown', commit: 'unknown' })
    writeFileSync(join(dir, 'part.json'), JSON.stringify({ version: '0.1.0', commit: '' }))
    assert.deepEqual(readBuildInfo(join(dir, 'part.json')), { version: '0.1.0', commit: 'unknown' })
    writeFileSync(join(dir, 'null.json'), 'null')
    assert.deepEqual(readBuildInfo(join(dir, 'null.json')), { version: 'unknown', commit: 'unknown' })
    writeFileSync(join(dir, 'ok.json'), JSON.stringify({ version: '0.1.0', commit: 'abcdef12' }))
    assert.deepEqual(readBuildInfo(join(dir, 'ok.json')), { version: '0.1.0', commit: 'abcdef12' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('构建脚本：version 取 bundle/package.json、commit 取 git 短提交；取不到写 unknown，不让构建失败', () => {
  const repo = new URL('../../../', import.meta.url).pathname
  const info = buildInfoOf(repo) as { version: string; commit: string }
  assert.equal(info.version, (JSON.parse(readFileSync(join(repo, 'bundle', 'package.json'), 'utf8')) as { version: string }).version)
  // 有 git 的检出写短提交；脱离 git 的副本（ci:local 的干净目录、打包）写 unknown——两种都是对的，按当前环境判。
  let head: string | undefined
  try { head = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { head = undefined }
  assert.equal(info.commit, head ?? 'unknown')
  const outside = mkdtempSync(join(tmpdir(), 'f013-nogit-'))
  try {
    assert.deepEqual(buildInfoOf(outside), { version: 'unknown', commit: 'unknown' }, '没有 bundle 目录、不在 git 里')
    const out = join(outside, 'lib', 'build-info.json')
    writeBuildInfo(out, repo)
    assert.deepEqual(readBuildInfo(out), info, '写出的文件读得回')
  } finally { rmSync(outside, { recursive: true, force: true }) }
})

test('storageRootOf：取 storage-json 行已解析的 root（先 fiber.effectiveConfig、再行项原文；按 id 或包名），只认绝对路径；读不到为 undefined', () => {
  const loader = (entries: unknown[]) => ({ entries: () => entries })
  assert.equal(storageRootOf(loader([{ options: { id: 'storage-json', config: { root: '/raw' } }, fiber: { effectiveConfig: { root: '/resolved' } } }])), '/resolved')
  assert.equal(storageRootOf(loader([{ options: { id: 'storage-json', config: { root: '/raw' } } }])), '/raw')
  assert.equal(storageRootOf(loader([{ options: { id: 'x', name: '@deepseek-ai/dsh-storage-json' }, fiber: { effectiveConfig: { root: '/by-name' } } }])), '/by-name')
  assert.equal(storageRootOf(loader([{ options: { id: 'storage-json', config: { root: { __jsExpr: 'x' } } }, fiber: { config: { root: '/raw-input' } } }])), undefined, 'cordis 4.1.0 的 fiber.config 是原始输入，不读')
  assert.equal(storageRootOf(loader([{ options: { id: 'storage-json', config: { root: 'relative' } } }])), undefined, '相对路径不认')
  assert.equal(storageRootOf(loader([{ options: { id: 'session-persistence-jsonl', config: { root: '/sessions' } } }])), undefined, '别的行不算')
  assert.equal(storageRootOf(undefined), undefined)
  assert.equal(storageRootOf({}), undefined)
  assert.equal(storageRootOf({ entries: () => { throw new Error('接口变了') } }), undefined)
})

test('storageRootOf（F052 T020，AC-003）：真实 cordis 4.1.0 Loader 行，`!!js` 表达式经 internal/config 求值后读 effectiveConfig 的实际路径', async () => {
  // 真实 fiber：Context + cordis-plugin-loader 1.1.0；行的 root 写成 YAML `!!js` 表达式（日用 profile 的 `!!js dshHomePath(...)` 同形）。
  const { Context } = await import('@deepseek-ai/cordis')
  const { default: Loader } = await import('@deepseek-ai/cordis-plugin-loader') as unknown as { default: new (...args: never[]) => unknown }
  const cordisVersion = (createRequire(import.meta.url)('@deepseek-ai/cordis/package.json') as { version: string }).version
  const pinned = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { orkest: { dsh: { pins: Record<string, string> } } }).orkest.dsh.pins['@deepseek-ai/cordis']
  assert.equal(cordisVersion, pinned, '须跑在钉住的 cordis 上，否则 raw / effective 的区分不成立')
  class TestLoader extends (Loader as unknown as new (ctx: unknown, config?: unknown) => { commit(): void }) { commit(): void { /* 不落盘 */ } }
  const ctx = new Context() as unknown as { plugin(p: unknown, c?: unknown): Promise<unknown>; get(name: string): unknown; fiber: { dispose(): Promise<void> } }
  try {
    await ctx.plugin(TestLoader)
    const loader = ctx.get('loader') as { import(name: string): Promise<unknown>; create(options: { name: string; config?: unknown }): Promise<string>; entries(): Iterable<{ options: { name?: string; config?: unknown }; fiber?: { config?: unknown; effectiveConfig?: unknown } }> }
    let applied: unknown
    const stub = { name: 'storage-json-stub', apply: (_: unknown, config: unknown) => { applied = config } }
    loader.import = async () => stub
    await loader.create({ name: '@deepseek-ai/dsh-storage-json', config: { root: { __jsExpr: "'/home/u/.dsh/profiles/p' + '/data/storages'" } } })
    const deadline = Date.now() + 5000
    while (applied === undefined && Date.now() < deadline) await new Promise(r => setTimeout(r, 10))
    const entry = [...loader.entries()].find(e => e.options.name === '@deepseek-ai/dsh-storage-json')
    assert.ok(entry?.fiber !== undefined, '行已装载')
    // 前提：fiber.config 是原始输入（表达式原样）；effectiveConfig 是求值后的值（不 await entry.fiber：它是 thenable）。
    assert.deepEqual((entry.fiber.config as { root: unknown }).root, { __jsExpr: "'/home/u/.dsh/profiles/p' + '/data/storages'" })
    assert.equal((entry.fiber.effectiveConfig as { root: unknown }).root, '/home/u/.dsh/profiles/p/data/storages')
    assert.equal(storageRootOf(loader), '/home/u/.dsh/profiles/p/data/storages', '关于页数据目录显示实际路径，不是未知')
  } finally { await ctx.fiber.dispose() }
})

test('coreFactsOf：每次现取默认档与前缀；数据位置缺省时不出字段', () => {
  let tier: ApprovalTier = 'standard'
  let prefix = 'ATL'
  const src = { defaultApprovalTier: () => tier, keyPrefix: () => prefix, workspace: '/w', dataRoot: () => undefined, lockPath: () => '/d/orkest.lock', build: () => ({ version: '0.1.0', commit: 'abcdef12' }) }
  assert.deepEqual(coreFactsOf(src), { defaultApprovalTier: 'standard', keyPrefix: 'ATL', workspace: '/w', lockPath: '/d/orkest.lock', build: { version: '0.1.0', commit: 'abcdef12' } })
  tier = 'strict'
  prefix = 'WEB'
  assert.deepEqual([coreFactsOf(src).defaultApprovalTier, coreFactsOf(src).keyPrefix], ['strict', 'WEB'])
})

test('F046 IR-001：coreFactsOf 报告 profile 目录；读不到或不是绝对路径时不出字段（新增字段一律 optional，#2）', () => {
  const base = { defaultApprovalTier: () => 'standard' as ApprovalTier, keyPrefix: () => 'ATL', workspace: '/w', dataRoot: () => undefined, lockPath: () => undefined, build: () => ({ version: 'v', commit: 'c' }) }
  assert.equal(coreFactsOf({ ...base, profileDir: () => '/home/u/.dsh/profiles/orkest' }).profileDir, '/home/u/.dsh/profiles/orkest')
  for (const bad of [undefined, '', 'relative/dir']) {
    assert.equal('profileDir' in coreFactsOf({ ...base, profileDir: () => bad }), false, `profileDir=${String(bad)}`)
  }
  assert.equal('profileDir' in coreFactsOf(base), false, '来源缺省（旧装配）')
})

test('F046-CODE-005：profileDir 按 realpath 规整（dsh 按 realpath 存工作区路径）；读不到 realpath 时原样', () => {
  const real = realpathSync(mkdtempSync(join(tmpdir(), 'f046-real-')))
  const link = join(mkdtempSync(join(tmpdir(), 'f046-link-')), 'profile')
  symlinkSync(real, link)
  try {
    const base = { defaultApprovalTier: () => 'standard' as ApprovalTier, keyPrefix: () => 'ATL', workspace: '/w', dataRoot: () => undefined, lockPath: () => undefined, build: () => ({ version: 'v', commit: 'c' }) }
    assert.equal(coreFactsOf({ ...base, profileDir: () => link }).profileDir, real, '符号链接解析到真实路径')
    assert.equal(coreFactsOf({ ...base, profileDir: () => '/no/such/f046-dir' }).profileDir, '/no/such/f046-dir', '不存在时原样')
  } finally {
    rmSync(link, { force: true })
    rmSync(real, { recursive: true, force: true })
  }
})

test('真实插件经 Remote 返回 coreFacts：配置的默认档与前缀、全局回退目录、构建信息', async () => {
  assert.ok(existsSync(LIB), 'core-service 未构建：先 pnpm --filter @qiaozhi/orkest-core-service build')
  const tmp = await tempRoot()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f013-facts-')))
  // 插件的快照对象库缺省在 <DSH_HOME>/orkest 下：隔离 DSH_HOME，不碰日用的 ~/.dsh。
  const previousHome = process.env['DSH_HOME']
  process.env['DSH_HOME'] = root
  const domain = await bootRealDomain(tmp.root)
  try {
    const executors = new FakeExecutors()
    for (const name of ['orkestExecutors', 'orkestRuntimes', 'sessionPersistence']) domain.ctx.provide(name)
    domain.ctx.set('orkestExecutors', executors)
    domain.ctx.set('orkestRuntimes', executors)
    domain.ctx.set('sessionPersistence', { async open() { return { async read() { return { events: [] } }, async close() { /* 替身 */ } } } })
    await domain.ctx.plugin(CoreStorage)
    await domain.ctx.plugin(await import(LIB.href), { workspace: root, tasks: { keyPrefix: 'WEB' }, approval: { defaultTier: 'strict' } })
    let projection: Record<string, (i: unknown) => Promise<unknown>> | undefined
    for (let i = 0; i < 300 && projection === undefined; i++) {
      projection = domain.ctx.get('orkestProjection' as never)
      if (projection === undefined) await new Promise(r => setTimeout(r, 10))
    }
    let facts: unknown
    for (let i = 0; i < 300; i++) {
      facts = await projection!['coreFacts']!({})
      if ((facts as { ok?: unknown }).ok !== false) break
      await new Promise(r => setTimeout(r, 10))
    }
    const built = readBuildInfo(new URL('../lib/build-info.json', import.meta.url))
    assert.deepEqual(facts, { defaultApprovalTier: 'strict', keyPrefix: 'WEB', workspace: root, build: built }, '单测宿主没有 Loader、实例锁与 profileContext：数据位置缺省')
    // F046 IR-001：宿主给出 profileContext 后，profileDir 每次现取（与 F043 scratchRootOf 同源）。
    domain.ctx.provide('profileContext')
    domain.ctx.set('profileContext', { dir: join(root, 'profile') })
    assert.equal((await projection!['coreFacts']!({}) as { profileDir?: string }).profileDir, join(root, 'profile'))
    assert.ok(existsSync(new URL('../lib/build-info.json', import.meta.url)), '构建写了 build-info.json')
    assert.notEqual(built.version, 'unknown', 'version 取自 bundle/package.json')
  } finally {
    await domain.dispose()
    await tmp.cleanup()
    rmSync(root, { recursive: true, force: true })
    if (previousHome === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previousHome
  }
})
