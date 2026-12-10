/**
 * F036 T010（`FR-001`, `NFR-003`, `AC-006`）：四个启动入口的组合配置都带门控（design §2「补丁层」、§7 静默失效风险）。
 *
 * 对日用入口 `tools/dogfood/orkest.sh`、e2e 的 `e2e/support/dsh.ts`、`tests/acceptance/f002/run.sh`、`tests/acceptance/f033/d007-rerun.ts`
 * 逐个取真实 dsh 的 `--dump-config`（隔离 `DSH_HOME`，profile 带 base / web-app / Orkest Core 三个 bundle），断言：
 * - 有 `orkest-executor-shared` 行 ⇒ 有门控行 `orkest-startup-gate`（`@qiaozhi/orkest-executor-shared/startup-gate`）；
 * - `webserver.inject` ⊇ 上游原值 ∪ `orkestStartupGate`——上游原值取同一 dsh 不挂门控补丁时的组合结果（即 web-app bundle 的
 *   `cordis.patch.yml`），上游给该行加了依赖而补丁没跟上即红；
 * - 补丁只改 `webserver` 的 `inject` 一个键（其余键与上游逐字相同）。
 * 找不到 dsh 时跳过（与 e2e 同一前置）。
 *
 * F041 T019（design §2.4）：执行器共享层并入 Core bundle，包只经 Core 可达、不在 profile 顶层 node_modules——日用入口改按
 * `--dump-config` 里有没有 `orkest-executor-shared` 行判定挂不挂门控（#29）。「只装 Core」入口挂门控、「共享层由 Core 带入」时检测
 * 命中；没有 Core（组合里没有该行）不挂。变异：把检测改回按 node_modules 路径判，「只装 Core」一例即红。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { assertDshVersion, dshBinOf } from '../../../tools/dsh-pin.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
// dsh 入口只经 tools/dsh-pin.mjs 解析；起 --dump-config 前断言版本（F052 FR-003）。
const DSH_BIN = dshBinOf()
const PROFILE = 'orkest-f036-compose'
const GATE_PATCH = join(REPO, 'packages/executor-shared/startup-gate.patch.yml')
const SKIP = existsSync(DSH_BIN) ? undefined : `找不到 dsh：${DSH_BIN}（用 DSH_BIN 指定 bin.js）`
const SKIP_DOGFOOD = SKIP ?? (existsSync(join(REPO, 'tools/dogfood/orkest.sh')) ? undefined : '公开仓不含 tools/dogfood')
const SKIP_F002 = SKIP ?? (existsSync(join(REPO, 'tests/acceptance/f002/run.sh')) ? undefined : '公开仓不含 tests/acceptance/f002')

let home = ''
let previousHome: string | undefined
let previousProfile: string | undefined

before(async () => {
  if (SKIP !== undefined) return
  assertDshVersion(DSH_BIN)
  home = await mkdtemp(join(tmpdir(), 'orkest-f036-compose-'))
  previousHome = process.env.DSH_HOME
  previousProfile = process.env.ORKEST_E2E_PROFILE
  // e2e 夹具在 import 时读这两个环境变量：先设好再动态 import，profile 建在隔离 home 里。
  process.env.DSH_HOME = home
  process.env.ORKEST_E2E_PROFILE = PROFILE
  const e2e = await import('../../../e2e/support/dsh.ts')
  e2e.ensureProfile(PROFILE)
})

after(async () => {
  if (SKIP !== undefined) return
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousProfile === undefined) delete process.env.ORKEST_E2E_PROFILE
  else process.env.ORKEST_E2E_PROFILE = previousProfile
  await rm(home, { recursive: true, force: true })
})

/** 组合后的 profile 树（顶层行按 `- id:` 切块）。 */
function dump(args: readonly string[]): Map<string, string> {
  const text = execFileSync(process.execPath, [DSH_BIN, ...args, '--dump-config'], {
    cwd: REPO, env: { ...process.env, DSH_HOME: home, NO_PROXY: '*', no_proxy: '*' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  const rows = new Map<string, string>()
  for (const block of text.split(/^(?=- id: )/m)) {
    const id = /^- id: (\S+)/.exec(block)?.[1]
    if (id !== undefined) rows.set(id, block.split('\n').filter(l => !l.startsWith('#')).join('\n').trimEnd())
  }
  return rows
}

/** 行块里的 `inject`（块列表或行内列表两种写法）。 */
function injectOf(block: string): string[] {
  const inline = /^ {2}inject: \[(.*)\]$/m.exec(block)
  if (inline !== null) return (inline[1] as string).split(',').map(s => s.trim()).filter(Boolean)
  const lines = block.split('\n')
  const at = lines.findIndex(l => l === '  inject:')
  if (at < 0) return []
  const out: string[] = []
  for (const line of lines.slice(at + 1)) {
    const m = /^ {4}- (\S+)$/.exec(line)
    if (m === null) break
    out.push(m[1] as string)
  }
  return out
}

/** 去掉 `inject` 键之后的行块（比较「只改了 inject」）。 */
function withoutInject(block: string): string {
  const lines = block.split('\n')
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    if (/^ {2}inject:/.test(line)) { skipping = !line.includes('['); continue }
    if (skipping && /^ {4}- /.test(line)) continue
    skipping = false
    out.push(line)
  }
  return out.join('\n')
}

function assertGated(entry: string, args: readonly string[]): void {
  const upstream = dump(['--profile', PROFILE]).get('webserver')
  assert.ok(upstream !== undefined, '上游组合里有 webserver 行（profile 带 web-app bundle）')
  const rows = dump(args)
  assert.ok(rows.has('orkest-executor-shared'), `${entry}：组合结果里有执行器共享层行`)
  const gate = rows.get('orkest-startup-gate')
  assert.ok(gate !== undefined, `${entry}：有执行器共享层行就必须有门控行`)
  assert.match(gate, /name: '@qiaozhi\/orkest-executor-shared\/startup-gate'/)
  assert.doesNotMatch(gate, /disabled: true/, `${entry}：门控行未停用`)
  const web = rows.get('webserver') as string
  const inject = injectOf(web)
  for (const dep of [...injectOf(upstream), 'orkestStartupGate']) {
    assert.ok(inject.includes(dep), `${entry}：webserver.inject 缺 ${dep}（上游原值 ${JSON.stringify(injectOf(upstream))}，组合后 ${JSON.stringify(inject)}）`)
  }
  assert.equal(withoutInject(web), withoutInject(upstream), `${entry}：补丁只改 webserver 的 inject 一个键`)
}

test('上游原值：同版本 dsh 不挂门控补丁时 webserver.inject 非空，补丁里的 inject 覆盖它的全部依赖', { skip: SKIP }, () => {
  const upstream = injectOf(dump(['--profile', PROFILE]).get('webserver') as string)
  assert.ok(upstream.length > 0, '上游 webserver 行有 inject（webStartup）')
  const patched = readFileSync(GATE_PATCH, 'utf8')
  for (const dep of upstream) assert.match(patched, new RegExp(`^ {4}- ${dep}$`, 'm'), `startup-gate.patch.yml 漏了上游依赖 ${dep}`)
})

test('日用入口 tools/dogfood/orkest.sh：打印出的启动命令组合后带门控', { skip: SKIP_DOGFOOD }, () => {
  // 执行器行来自 profile 目录的 dogfood.patch.yml（仓库外；F041 起执行器共享层由 Core 带入，这里只放一个执行器行）；入口本身每次追加门控补丁。
  writeFileSync(join(home, 'profiles', PROFILE, 'dogfood.patch.yml'), `- insert:\n    - id: orkest-executor-codex\n      name: '@qiaozhi/orkest-executor-codex'\n`)
  const printed = execFileSync('bash', [join(REPO, 'tools/dogfood/orkest.sh')], {
    cwd: REPO, encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_BIN, ORKEST_PROFILE: PROFILE, ORKEST_DOGFOOD_WT: REPO, ORKEST_PRINT_CMD: '1' },
  })
  const argv = printed.split('\n').filter(l => l !== '' && !l.startsWith('#'))
  assert.equal(argv[0], 'node')
  assert.equal(argv[1], DSH_BIN)
  assert.ok(argv.includes(GATE_PATCH), `入口挂了门控补丁：${argv.join(' ')}`)
  assertGated('dogfood', argv.slice(2))
})

test('F041：共享层由 Core 带入——迁移后的日用入口（可选执行器以 bundle 层装入、没有 dogfood 行），检测命中、组合后带门控', { skip: SKIP_DOGFOOD }, async () => {
  const daily = `${PROFILE}-daily-bundles`
  const e2e = await import('../../../e2e/support/dsh.ts')
  e2e.ensureProfile(daily, ['@qiaozhi/orkest-executor-codex'])
  // 完成标记：模拟迁移已做过（打印模式本来也不迁移），入口只按 profile 现状组合。
  mkdirSync(join(home, 'profiles', daily, '.f013-migration'), { recursive: true })
  writeFileSync(join(home, 'profiles', daily, '.f013-migration', 'done'), 'x')
  const printed = execFileSync('bash', [join(REPO, 'tools/dogfood/orkest.sh')], {
    cwd: REPO, encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_BIN, ORKEST_PROFILE: daily, ORKEST_DOGFOOD_WT: REPO, ORKEST_PRINT_CMD: '1' },
  })
  const argv = printed.split('\n').filter(l => l !== '' && !l.startsWith('#'))
  assert.ok(argv.includes(GATE_PATCH), `入口挂了门控补丁：${argv.join(' ')}`)
  assert.ok(!argv.some(a => a.endsWith('dogfood.patch.yml')), '没有 dogfood 覆盖层')
  const rows = dump(argv.slice(2))
  assert.ok(rows.has('orkest-runner-local'), 'Core bundle 一并插出 runner 行')
  assert.ok(rows.has('orkest-executor-codex'), '可选执行器 bundle 照常')
  assertGated('dogfood-bundles', argv.slice(2))
})

test('F013 T006：启动前的 bundle 装载检查——peer 不满足的 Orkest bundle 被列出（与 dsh 启动时同一判定），满足的不列', { skip: SKIP }, async (t) => {
  const maintenanceFile = join(REPO, 'tools/dogfood/profile-maintenance.mjs')
  if (!existsSync(maintenanceFile)) { t.skip('公开仓不含 tools/dogfood'); return }
  const { skippedOrkestBundles } = await import(pathToFileURL(maintenanceFile).href) as {
    skippedOrkestBundles: (dir: string, dshBin: string) => Promise<readonly { name: string; reason: string }[] | undefined>
  }
  const daily = `${PROFILE}-daily-bundles`
  const dir = join(home, 'profiles', daily)
  assert.deepEqual(await skippedOrkestBundles(dir, DSH_BIN), [], '本仓的可选 bundle 与这份 dsh 兼容')
  const fake = join(home, 'fake-bundle')
  mkdirSync(fake, { recursive: true })
  writeFileSync(join(fake, 'package.json'), JSON.stringify({ name: '@qiaozhi/orkest-fake', version: '0.0.1', peerDependencies: { '@deepseek-ai/dsh-base': '9.9.9' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(fake, 'cordis.patch.yml'), '- insert: []\n')
  mkdirSync(join(dir, 'node_modules', '@qiaozhi'), { recursive: true })
  symlinkSync(fake, join(dir, 'node_modules', '@qiaozhi', 'orkest-fake'))
  const manifest = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } }
  pkg.dependencies['@qiaozhi/orkest-fake'] = `link:${fake}`
  pkg.dsh.profile.bundles.push('@qiaozhi/orkest-fake')
  writeFileSync(manifest, JSON.stringify(pkg, null, 2))
  const skipped = await skippedOrkestBundles(dir, DSH_BIN)
  assert.equal(skipped?.length, 1)
  assert.equal(skipped?.[0]?.name, '@qiaozhi/orkest-fake')
  assert.match(skipped?.[0]?.reason ?? '', /incompatible|peerDependencies/u)
  assert.equal(await skippedOrkestBundles(dir, join(home, 'no-such-dsh.js')), undefined, '找不到 app-boot：不提示')
})

test('e2e 入口 e2e/support/dsh.ts：用例补丁 + 门控补丁组合后带门控', { skip: SKIP }, async () => {
  const e2e = await import('../../../e2e/support/dsh.ts')
  const patch = join(home, 'e2e.patch.yml')
  writeFileSync(patch, e2e.patchOf(join(home, 'e2e-root'), {}))
  assertGated('e2e', ['--profile', PROFILE, ...e2e.patchArgsOf(patch)])
})

test('F002 验收入口 tests/acceptance/f002/run.sh：每次调用 dsh 都带 PATCHES（含门控补丁），组合后带门控；文档里的命令同样挂门控补丁', { skip: SKIP_F002 }, () => {
  const script = readFileSync(join(REPO, 'tests/acceptance/f002/run.sh'), 'utf8')
  assert.match(script, /^PATCHES=\(--patch "\$PATCH" --patch "\$REPO\/packages\/executor-shared\/startup-gate\.patch\.yml"\)$/m)
  const calls = script.split('\n').filter(l => l.trim().startsWith('$DSH '))
  assert.ok(calls.length > 0)
  for (const call of calls) assert.match(call, /"\$\{PATCHES\[@\]\}"/, `run.sh 的 dsh 调用漏了门控补丁：${call}`)
  for (const doc of ['tests/acceptance/f002/profile.md', 'tests/acceptance/f002/takeover.md', 'tests/acceptance/f002/profile.patch.yml']) {
    for (const line of readFileSync(join(REPO, doc), 'utf8').split('\n').filter(l => l.includes('--patch tests/acceptance/f002/profile.patch.yml'))) {
      assert.match(line, /--patch tests\/acceptance\/f002\/profile\.patch\.yml --patch packages\/executor-shared\/startup-gate\.patch\.yml/, `${doc}：${line}`)
    }
  }
  assertGated('f002', ['--profile', PROFILE, '--patch', join(REPO, 'tests/acceptance/f002/profile.patch.yml'), '--patch', GATE_PATCH])
})

test('F008 T016（F008-DOC-042）：zcode 行进 e2e patchOf（real + zcode）与 F002 profile.patch.yml，组合后行在、未停用，且照样带门控；缺省不挂', { skip: SKIP }, async () => {
  const e2e = await import('../../../e2e/support/dsh.ts')
  const zcodeRow = (rows: Map<string, string>) => rows.get('orkest-executor-zcode')
  const withZcode = join(home, 'e2e-zcode.patch.yml')
  writeFileSync(withZcode, e2e.patchOf(join(home, 'e2e-zcode-root'), { executors: 'real', zcode: true }))
  const e2eArgs = ['--profile', PROFILE, ...e2e.patchArgsOf(withZcode)]
  const row = zcodeRow(dump(e2eArgs))
  assert.ok(row !== undefined, 'e2e patchOf（real + zcode）组合后有 zcode 行')
  assert.match(row, /name: '@qiaozhi\/orkest-executor-zcode'/)
  assert.doesNotMatch(row, /disabled: true/)
  assertGated('e2e+zcode', e2eArgs)
  const plain = join(home, 'e2e-real.patch.yml')
  writeFileSync(plain, e2e.patchOf(join(home, 'e2e-real-root'), { executors: 'real' }))
  assert.equal(zcodeRow(dump(['--profile', PROFILE, ...e2e.patchArgsOf(plain)])), undefined, '缺省不挂 zcode（多一个真实执行器会改变别的冒烟的派工目标）')
  const f002Patch = join(REPO, 'tests/acceptance/f002/profile.patch.yml')
  if (existsSync(f002Patch)) {
    const f002 = dump(['--profile', PROFILE, '--patch', f002Patch, '--patch', GATE_PATCH])
    assert.ok(zcodeRow(f002) !== undefined, 'F002 profile.patch.yml（日用叠加层的模板）有 zcode 行')
  }
})

test('F033 重采入口 tests/acceptance/f033/d007-rerun.ts：自己的补丁 + 门控补丁组合后带门控', { skip: SKIP }, async (t) => {
  const rerunFile = join(REPO, 'tests/acceptance/f033/d007-rerun.ts')
  if (!existsSync(rerunFile)) { t.skip('公开仓不含 tests/acceptance'); return }
  const d007 = await import(pathToFileURL(rerunFile).href) as {
    patchOf: (root: string) => string
    patchArgsOf: (patch: string) => string[]
  }
  const patch = join(home, 'd007.patch.yml')
  writeFileSync(patch, d007.patchOf(join(home, 'd007-root')))
  assertGated('d007', ['--profile', PROFILE, ...d007.patchArgsOf(patch)])
})

/** 只链 Core bundle 的 profile（Core bundle 带入执行器共享层），bundle 顺序同日用入口：base → web-app → 给定的。 */
function bareProfile(name: string, bundles: readonly string[]): void {
  execFileSync(process.execPath, [DSH_BIN, 'plugin', '--profile', name, 'add', join(REPO, 'bundle')], {
    cwd: REPO, env: { ...process.env, DSH_HOME: home, NO_PROXY: '*', no_proxy: '*' }, stdio: 'pipe',
  })
  const manifest = join(home, 'profiles', name, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { dsh?: { profile?: { bundles?: string[] } } }
  pkg.dsh = { ...pkg.dsh, profile: { ...pkg.dsh?.profile, bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...bundles] } }
  writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`)
}

function printedRun(profile: string): { status: number | null; stderr: string; argv: string[] } {
  const run = spawnSync('bash', [join(REPO, 'tools/dogfood/orkest.sh')], {
    cwd: REPO, encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_BIN, ORKEST_PROFILE: profile, ORKEST_DOGFOOD_WT: REPO, ORKEST_PRINT_CMD: '1' },
  })
  return { status: run.status, stderr: run.stderr, argv: run.stdout.split('\n').filter(l => l !== '' && !l.startsWith('#')) }
}

test('F041：只装 Core——执行器共享层只经 Core 可达（profile 顶层 node_modules 里没有它），日用入口按 --dump-config 的行判定，挂门控', { skip: SKIP_DOGFOOD }, () => {
  const bare = 'orkest-f041-core-only'
  bareProfile(bare, ['@qiaozhi/orkest-core'])
  assert.equal(existsSync(join(home, 'profiles', bare, 'node_modules', '@qiaozhi', 'orkest-executor-shared')), false, '前提：按 node_modules 路径判会落空')
  const run = printedRun(bare)
  assert.equal(run.status, 0, run.stderr)
  assert.ok(run.argv.includes(GATE_PATCH), `只装 Core 也挂门控补丁：${run.argv.join(' ')}`)
  assertGated('core-only', run.argv.slice(2))
})

test('F036-CODE-001 / F041：组合里没有执行器共享层行（profile 没装 Orkest Core）时不挂门控补丁（否则门控行导入失败、必需的 webserver 起不来），组合结果与上游相同', { skip: SKIP_DOGFOOD }, () => {
  const bare = 'orkest-f036-compose-bare'
  bareProfile(bare, [])
  const run = printedRun(bare)
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stderr, /组合结果里没有执行器共享层行/)
  assert.equal(run.argv.includes(GATE_PATCH), false, `没有执行器共享层行不挂门控补丁：${run.argv.join(' ')}`)
  const rows = dump(run.argv.slice(2))
  assert.equal(rows.has('orkest-executor-shared'), false)
  assert.equal(rows.has('orkest-startup-gate'), false)
  assert.equal(rows.get('webserver'), dump(['--profile', bare]).get('webserver'), 'webserver 行与上游一致')
})
