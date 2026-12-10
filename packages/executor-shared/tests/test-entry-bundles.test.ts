/**
 * F013 T003（`FR-009`，文档检视 F013-DOC-005 / 021）—— 测试入口在 `dsh plugin add` 之后把 bundles 归一：
 * 缺省剔除全部可选 Orkest bundle（否则全新 profile 上它们被自动加成 bundle 层、与 `--patch` 重复插行，
 * 「缺省不挂 = 未安装」的用例前提静默失效）；显式要求的才装回，排在 Core 之后。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizedBundles, normalizeProfileBundles, OPTIONAL_BUNDLES, rowsOfBundles } from '../../../e2e/support/bundles.ts'

const ROOT = new URL('../../../', import.meta.url)
const NOTIFY = '@qiaozhi/orkest-notify'
const SHARED = '@qiaozhi/orkest-executor-shared'
const CODEX = '@qiaozhi/orkest-executor-codex'

test('缺省剔除全部可选 bundle，顺序 base → web-app → Core；其它非 Orkest 的项保留', () => {
  const current = ['@deepseek-ai/dsh-base', '@qiaozhi/orkest-core', NOTIFY, '@qiaozhi/orkest-artifact', 'some-third-party', '@deepseek-ai/dsh-web-app']
  assert.deepEqual(normalizedBundles(current), ['@deepseek-ai/dsh-base', 'some-third-party', '@deepseek-ai/dsh-web-app', '@qiaozhi/orkest-core'])
  assert.deepEqual(normalizedBundles(undefined), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@qiaozhi/orkest-core'])
})

test('按用例装回：只留要求的，按清单顺序排在 Core 之后；不在清单里的名字直接报错（F041：并入 Core 的执行器共享层也不是可选 bundle）', () => {
  assert.deepEqual(normalizedBundles(['@deepseek-ai/dsh-base'], [NOTIFY, CODEX]).slice(-3), ['@qiaozhi/orkest-core', CODEX, NOTIFY])
  assert.throws(() => normalizedBundles([], ['@qiaozhi/orkest-core']), /不是可选 Orkest bundle/)
  assert.throws(() => normalizedBundles([], [SHARED]), /不是可选 Orkest bundle/)
})

test('F041：存量清单里的执行器共享层（并入 Core 的旧 bundle）归一时剔除，不留成第二份行', () => {
  assert.deepEqual(normalizedBundles(['@deepseek-ai/dsh-base', '@qiaozhi/orkest-core', SHARED, NOTIFY], [NOTIFY]), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@qiaozhi/orkest-core', NOTIFY])
})

test('改写 profile 的 package.json，且写后不含未要求的可选 bundle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'f013-bundles-'))
  try {
    const manifest = join(dir, 'package.json')
    writeFileSync(manifest, JSON.stringify({ name: 'p', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@qiaozhi/orkest-core', NOTIFY] } } }))
    assert.deepEqual(normalizeProfileBundles(manifest), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@qiaozhi/orkest-core'])
    assert.deepEqual((JSON.parse(readFileSync(manifest, 'utf8')) as { dsh: { profile: { bundles: string[] } } }).dsh.profile.bundles.includes(NOTIFY), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('装回的 bundle 自带的行：--patch 不得再插', () => {
  assert.deepEqual([...rowsOfBundles([CODEX, NOTIFY])].sort(), ['orkest-executor-codex', 'orkest-notify'])
  assert.deepEqual([...rowsOfBundles([SHARED])], [], 'F041：执行器共享层不再是可选 bundle')
  assert.equal(OPTIONAL_BUNDLES.length >= 7, true)
})

test('结构断言：每个 `dsh plugin add` 的测试入口之后都归一 bundles', () => {
  const entries = ['e2e/support/dsh.ts', 'tests/acceptance/f004/legacy.ts', 'tests/acceptance/f004/probe-resume-after-restart.ts', 'tests/acceptance/f033/d007-rerun.ts']
    .filter(file => file === 'e2e/support/dsh.ts' || existsSync(new URL(file, ROOT)))
  for (const file of entries) {
    const text = readFileSync(new URL(file, ROOT), 'utf8')
    assert.match(text, /'plugin', '--profile'/u, `${file} 仍是 plugin add 入口`)
    assert.match(text, /normalizeProfileBundles\(/u, `${file} 在 plugin add 之后归一 bundles`)
  }
})

test('startDsh 的 bundles 选项：装回的 bundle 自带的行不再经 --patch 插入，其余行照旧', async () => {
  const { patchOf } = await import('../../../e2e/support/dsh.ts')
  const plain = patchOf('/r', { executors: 'real', notify: true })
  assert.match(plain, /- id: orkest-executor-codex$/mu)
  assert.match(plain, /- id: orkest-notify/u)
  const bundled = patchOf('/r', { executors: 'real', opencode: true, notify: true, bundles: [CODEX, NOTIFY] })
  assert.doesNotMatch(bundled, /- id: orkest-executor-codex$/mu)
  assert.doesNotMatch(bundled, /- id: orkest-notify$/mu)
  assert.match(bundled, /- id: orkest-executor-opencode$/mu, '没装回的执行器照旧经 --patch 插入')
  assert.match(bundled, /^- id: orkest-core-service$/mu, '行配置照旧')
})

test('F041：用例补丁不再插 Core 带入的行（执行器共享层、本机运行时）；共享层行配置写成对已有行的覆盖；dsh 原生成员行缺省停用、显式 dshNative 才开', async () => {
  const { patchOf } = await import('../../../e2e/support/dsh.ts')
  for (const options of [{}, { executors: 'real' as const }]) {
    const patch = patchOf('/r', options)
    assert.doesNotMatch(patch, /^ {4}- id: orkest-(executor-shared|runner-local|executor-dsh-native)$/mu, '不插第二份 Core 行')
    assert.match(patch, /^- id: orkest-executor-dsh-native\n {2}disabled: true$/mu, '缺省停用：不可用态（不调真实模型）')
  }
  assert.doesNotMatch(patchOf('/r', { dshNative: true }), /orkest-executor-dsh-native/u, '显式打开：不写停用')
  assert.match(patchOf('/r', { executorSharedConfig: { idleRecycleMinutes: 1 } }), /^- id: orkest-executor-shared\n {2}config: \{"idleRecycleMinutes":1\}$/mu)
})

test('F013-CODE-008 装回的 bundle 自带的行又给了行配置：startDsh 直接报错，不静默丢掉配置', async () => {
  const { patchOf } = await import('../../../e2e/support/dsh.ts')
  assert.throws(() => patchOf('/r', { executors: 'real', notify: true, notifyConfig: { channels: { desktop: false } }, bundles: [NOTIFY] }), /orkest-notify/u)
  assert.doesNotThrow(() => patchOf('/r', { executors: 'real', notify: true, notifyConfig: { channels: { desktop: false } }, bundles: [CODEX] }), '配置给的是没装回的行：照旧')
})
