/**
 * F035 T017（FR-004 / AC-004，DQ-002）：Orkest Core 以 **bundle 层**装入 profile，配置编辑器才能写协调者设置。
 *
 * 在隔离的 `DSH_HOME` 下按 e2e / 冒烟同一装法（`ensureProfile`：`dsh plugin add` 链接本检出的包与 `bundle/`，bundles 排成
 * base → web-app → `@qiaozhi/orkest-core`）建一个干净 profile，然后用钉住版本 dsh 自己的 app-boot 读它：
 * - `layers` 里 Orkest bundle 的 packageDir 指向本轮检出、没有被跳过的 bundle；Core 三行在组合结果里各恰好一次；
 * - 照配置编辑器写入前的判定（`boot/config-editor/src/index.ts:136-140`：把候选写进 profile patch 再组合，有效值须等于候选），
 *   非缺省的协调载体可写入；反证：旧的 `--patch bundle/cordis.patch.yml` 装法下同一写入会被判为「被命令行覆盖层遮住」而拒绝。
 * 编辑器真实写文件、热生效、重启保持由旅程 J3（`tests/journeys/f035/j3-coordinator-config.test.ts`）端到端覆盖。
 *
 * 只在 `DSH_HOME` 指向非日用目录、且能找到 dsh（`tools/dsh-pin.mjs` 解析，版本须等于钉住值）时运行：`DSH_HOME=$(mktemp -d) node --test tests/profile/bundle-layer.test.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { assertDshVersion, pinnedDsh } from '../../tools/dsh-pin.mjs'
import { CORE_BUNDLE, DSH_BIN, DSH_HOME, ensureProfile } from '../../e2e/support/dsh.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const PROFILE = 'orkest-f035-bundle-layer'
const CORE_ROWS = ['orkest-core-storage', 'orkest-core-service', 'orkest-core-ui']
const CARRIER = 'codex/cli-login/gpt-5-codex/medium'

const isolated = process.env.DSH_HOME !== undefined && resolve(process.env.DSH_HOME) !== resolve(join(homedir(), '.dsh'))
const skip = !isolated ? '未设隔离的 DSH_HOME' : !existsSync(DSH_BIN) ? `找不到 dsh：${DSH_BIN}` : undefined

interface Entry { readonly id?: string; readonly name?: string; readonly config?: unknown; readonly group?: boolean }
interface Layer { readonly packageName: string; readonly packageDir: string; readonly patches: unknown[] }
interface Profile { readonly layers: Layer[]; readonly skippedBundles: unknown[]; readonly patches: unknown[] }
interface AppBoot {
  loadProfileDirectory(bin: string, dir: string, anchor: string, options?: { userLayer?: boolean }): Profile
  readProfilePatches(bin: string, context: object, initial?: Profile): unknown[]
  composeEntries(layers: readonly unknown[][]): Entry[]
  loadOverlayPatches(bin: string, file: string): unknown[]
}

const flatten = (rows: readonly Entry[]): Entry[] => rows.flatMap(row => [row, ...(row.group === true && Array.isArray(row.config) ? flatten(row.config as Entry[]) : [])])

async function appBoot(): Promise<{ boot: AppBoot; anchor: string }> {
  assertDshVersion(DSH_BIN)
  const anchor = realpathSync(join(dirname(realpathSync(DSH_BIN)), '..', 'package.json'))
  const require = createRequire(anchor)
  assert.equal((require('@deepseek-ai/dsh-app-boot/package.json') as { version: string }).version, pinnedDsh().version)
  return { boot: await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href) as AppBoot, anchor }
}

test('干净 profile：Orkest bundle 层指向本轮检出、无跳过、排在 web-app 之后；Core 三行各恰好一次', { skip }, async () => {
  ensureProfile(PROFILE)
  const { boot, anchor } = await appBoot()
  const dir = join(DSH_HOME, 'profiles', PROFILE)
  const loaded = boot.loadProfileDirectory('dsh', dir, anchor)
  assert.deepEqual(loaded.skippedBundles, [], '不得有被跳过的 bundle（解析不到即静默漏载 Core）')
  const names = loaded.layers.map(l => l.packageName)
  assert.deepEqual(names.slice(-2), ['@deepseek-ai/dsh-web-app', CORE_BUNDLE], 'Core 排在 web-app 之后')
  const core = loaded.layers.find(l => l.packageName === CORE_BUNDLE)!
  assert.equal(realpathSync(core.packageDir), realpathSync(join(REPO, 'bundle')), 'packageDir 指向本轮检出')
  const context = { name: PROFILE, dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: REPO, home: DSH_HOME, startedBundles: names, overlays: [], telemetryDisabledEnv: undefined }
  const rows = flatten(boot.composeEntries([boot.readProfilePatches('dsh', context)]))
  for (const id of CORE_ROWS) assert.equal(rows.filter(r => r.id === id).length, 1, `${id} 恰好一次`)
  assert.equal(rows.find(r => r.id === 'ui-sidebar' && (r as { disabled?: unknown }).disabled === true) !== undefined, true, 'Core 的 patch 停用了 web-app 的 ui-sidebar')
})

test('配置编辑器的写入判定：bundle 层装法下非缺省协调载体可写入；旧的 --patch 装法下同一写入被拒（反证）', { skip }, async () => {
  ensureProfile(PROFILE)
  const { boot, anchor } = await appBoot()
  const dir = join(DSH_HOME, 'profiles', PROFILE)
  const next = { coordinator: { defaultCarrier: CARRIER } }
  const candidate = { id: 'orkest-core-service', name: '@qiaozhi/orkest-core-service', config: next }
  const effectiveOf = (profile: Profile, overlays: unknown[]): unknown => {
    const context = { name: PROFILE, dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: REPO, home: DSH_HOME, startedBundles: [], overlays, telemetryDisabledEnv: undefined }
    const patches = boot.readProfilePatches('dsh', context, { ...profile, patches: [...profile.patches, candidate] })
    return flatten(boot.composeEntries([patches])).find(r => r.id === 'orkest-core-service')?.config ?? {}
  }
  const loaded = boot.loadProfileDirectory('dsh', dir, anchor)
  assert.deepEqual(effectiveOf(loaded, []), next, 'bundle 层装法：有效值等于候选 → 编辑器写入')

  const legacy = { ...loaded, layers: loaded.layers.filter(l => l.packageName !== CORE_BUNDLE) }
  const overlay = boot.loadOverlayPatches('dsh', join(REPO, 'bundle', 'cordis.patch.yml'))
  assert.notDeepEqual(effectiveOf(legacy, overlay), next, '旧装法：profile 层写入时目标行尚不存在、被跳过，编辑器判为被覆盖而拒写')
})
