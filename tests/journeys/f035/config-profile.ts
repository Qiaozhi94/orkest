/**
 * T103 / AC-004，承接 T013：真实 Loader + app-boot + ConfigEditor，profile 全在 DSH_HOME。
 * 不仿造 settings / volatile / edit；钉住版本的 boot 包可由本仓解析，或由 F035_CONFIG_RUNTIME_DIR
 * 指向同版本 dsh 安装锚点。0.1.6 不具备此服务，旅程在公开 Config 拒绝非法输入的断言处立红。
 */
import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import { assertDshVersion, dshBinOf, pinnedDsh } from '../../../tools/dsh-pin.mjs'
import { REPO } from './harness.ts'

export interface ConfigEntry { options: { id: string; config?: Record<string, unknown> } }
export interface ConfigEditor {
  documentPath: string
  entries(): ConfigEntry[]
  edit(entry: ConfigEntry, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

/** 测试运行时只加载上游包；从不读取 / 创建日用 profile。 */
export async function prepareConfigProfile(home: string) {
  assert.equal(process.env.DSH_HOME, home)
  const dir = join(home, 'profiles', 'f035-config')
  const bundleDir = join(dir, 'node_modules', 'f035-journey-bundle')
  const patchPath = join(dir, 'cordis.patch.yml')
  const rootPath = join(dir, 'root.yml')
  await mkdir(bundleDir, { recursive: true })
  if (!existsSync(patchPath)) await writeFile(patchPath, '[]\n')
  await writeFile(rootPath, '[]\n')
  await writeFile(join(bundleDir, 'package.json'), JSON.stringify({ name: 'f035-journey-bundle', version: '0.0.0', exports: { './package.json': './package.json' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  await writeFile(join(bundleDir, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'orkest-core-service', name: pathToFileURL(join(REPO, 'packages/core-service/lib/index.js')).href, config: { workspace: '/fixture/workspace', scratchRoot: join(home, 'scratch') } }] }]))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'f035-config-profile', private: true, dsh: { profile: { bundles: ['f035-journey-bundle'] } }, dependencies: { 'f035-journey-bundle': 'file:node_modules/f035-journey-bundle' } }))
  return { dir, patchPath, rootPath }
}

/** dsh 入口只经 tools/dsh-pin.mjs 解析（F052 FR-003）。 */
const dshBin = (): string => dshBinOf()

/**
 * 远端 CI（`CI=true`）没有钉住版本的 dsh 检出：真实 Loader / ConfigEditor 旅程在那里跳过并写明原因（同 f015 的
 * `skipWithoutDshOnCi`）。本地缺检出不跳过，照原样失败。
 */
export function skipWithoutDshOnCi(): string | false {
  if (process.env.CI !== 'true' || process.env.F035_CONFIG_RUNTIME_DIR !== undefined) return false
  try { createRequire(join(REPO, 'package.json')).resolve('@deepseek-ai/dsh-config-editor'); return false } catch { /* 回落到检出 */ }
  return existsSync(dshBin()) ? false : '远端 CI 无钉住版本的 dsh 检出（DSH_BIN）：真实 profile 配置旅程只在本地 ci:local 跑'
}

export async function mountConfigProfile(ctx: Context, home: string): Promise<Fiber> {
  const repoRequire = createRequire(join(REPO, 'package.json'))
  let installAnchor = join(REPO, 'package.json')
  if (process.env.F035_CONFIG_RUNTIME_DIR !== undefined) installAnchor = join(process.env.F035_CONFIG_RUNTIME_DIR, 'package.json')
  else {
    try { repoRequire.resolve('@deepseek-ai/dsh-config-editor') }
    catch {
      // 与 e2e/support/dsh.ts 的 dsh 入口一致；只解析模块，不启动共享检出、也不切换它。
      installAnchor = realpathSync(assertDshVersion(dshBin()).bin)
    }
  }
  const cliRequire = createRequire(installAnchor)
  // config-editor 等由 dsh-base bundle 依赖、不是 CLI 的直接依赖：CLI 解析不到时从 dsh-base 包解析（运行时实际加载的位置）。
  const baseRequire = createRequire(cliRequire.resolve('@deepseek-ai/dsh-base/package.json'))
  const require = Object.assign((name: string): unknown => { try { return cliRequire(name) } catch { return baseRequire(name) } }, {
    resolve: (name: string): string => { try { return cliRequire.resolve(name) } catch { return baseRequire.resolve(name) } },
  })
  const runtime = (name: string) => import(pathToFileURL(require.resolve(name)).href)
  const Loader = (await runtime('@deepseek-ai/cordis-plugin-loader')).default
  const appBoot = await runtime('@deepseek-ai/dsh-app-boot')
  const Editor = (await runtime('@deepseek-ai/dsh-config-editor')).default
  const editorVersion = require('@deepseek-ai/dsh-config-editor/package.json') as { version: string }
  const coreRequire = createRequire(join(REPO, 'packages/core-service/package.json'))
  assert.equal((require('@deepseek-ai/cordis/package.json') as { version: string }).version,
    (coreRequire('@deepseek-ai/cordis/package.json') as { version: string }).version, '配置运行时与本仓 Cordis 必须同版本')
  assert.equal(editorVersion.version, pinnedDsh().version)
  const { dir, patchPath, rootPath } = await prepareConfigProfile(home)
  const profile = { name: 'f035-config', dir, patchPath, installAnchor, cwd: REPO, home, startedBundles: ['f035-journey-bundle'], overlays: [], telemetryDisabledEnv: undefined }
  ctx.provide('profileContext')
  ctx.set('profileContext', profile)
  const loaderFork = await ctx.plugin(Loader, { baseUrl: pathToFileURL(join(dir, '/')).href })
  const patches = appBoot.readProfilePatches('dsh', profile)
  await appBoot.mountRootInclude(ctx, rootPath, patches)
  await ctx.plugin(Editor)
  const editor = ctx.get('configEditor') as ConfigEditor
  // 根 include 异步装载子条目：等编辑器看到 Core 行（有上限），再断言。
  for (let i = 0; i < 500 && !editor.entries().some(e => e.options.id === 'orkest-core-service'); i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(editor.entries().some(e => e.options.id === 'orkest-core-service'), '真实 profile 配置服务找到 Core 配置行')
  return loaderFork
}
