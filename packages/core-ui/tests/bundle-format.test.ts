import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allowedExternals } from '../../../build/client-bundle.ts'

const require = createRequire(import.meta.url)
const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const artifactPath = join(packageRoot, 'lib/client.js')
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
  readonly name: string
}
const sharedConfig = fileURLToPath(new URL('../../../build/client-bundle.ts', import.meta.url))

const artifact = (): string => readFileSync(artifactPath, 'utf8')

const requireSpecifiers = (source: string): readonly string[] => [
  ...new Set([...source.matchAll(/require\("([^"]+)"\)/gu)].map((match) => match[1] as string)),
]

interface FixtureResult {
  readonly status: number | null
  readonly output: string
  readonly code?: string
}

const formatSpawnDiagnostics = (error: unknown, signal: NodeJS.Signals | null): string => [
  error ? `[spawnSync error] ${String(error)}\n` : '',
  signal ? `[spawnSync signal] ${signal}\n` : '',
].join('')

/**
 * Build a throwaway fixture entry through the shared config in a temp dir.
 * @param id - fixture package name.
 * @param entrySource - fixture `src/client/index.ts` contents.
 * @param spawn - process launcher; injectable so the diagnostics wiring itself is testable.
 * @returns process status and combined stdout/stderr.
 */
const buildFixture = (id: string, entrySource: string, spawn: typeof spawnSync = spawnSync): FixtureResult => {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-bundle-'))
  try {
    mkdirSync(join(dir, 'src/client'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: id, version: '0.0.0', type: 'module', private: true }))
    writeFileSync(join(dir, 'src/client/index.ts'), entrySource)
    writeFileSync(
      join(dir, 'tsdown.config.ts'),
      `import { clientBundle } from ${JSON.stringify(sharedConfig)}\n`
      + `export default clientBundle({ id: ${JSON.stringify(id)}, entry: ${JSON.stringify(join(dir, 'src/client/index.ts'))}, packageRoot: ${JSON.stringify(dir)} })\n`,
    )
    const run = spawn(process.execPath, [require.resolve('tsdown/run'), '--config', join(dir, 'tsdown.config.ts')], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 120_000,
    })
    let code: string | undefined
    try {
      code = readFileSync(join(dir, 'lib/client.js'), 'utf8')
    } catch {
      code = undefined
    }
    // spawnSync 的 error / signal 不进 stdout/stderr：受限环境（如 Codex 沙箱的 EPERM）下只有它们能说明原因
    const diagnostics = formatSpawnDiagnostics(run.error, run.signal)
    return { status: run.status, output: `${run.stdout ?? ''}${run.stderr ?? ''}${diagnostics}`, code }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('bundle fixture diagnostics preserve spawn errors and signals', () => {
  const output = formatSpawnDiagnostics(new Error('EPERM'), 'SIGTERM')
  assert.match(output, /\[spawnSync error\].*EPERM/u)
  assert.match(output, /\[spawnSync signal\] SIGTERM/u)
})

test('bundle fixture output carries spawn diagnostics when the build process cannot run', () => {
  const failingSpawn = (() => ({
    pid: 0, output: [], stdout: '', stderr: '', status: null, signal: 'SIGTERM', error: new Error('spawnSync node EPERM'),
  })) as unknown as typeof spawnSync
  const result = buildFixture('orkest-bundle-spawn-failure-fixture', 'export const value = 1\n', failingSpawn)
  assert.equal(result.status, null)
  assert.match(result.output, /\[spawnSync error\].*EPERM/u)
  assert.match(result.output, /\[spawnSync signal\] SIGTERM/u)
})

test('bundle format: artifact is one window.__ModuleLoader__.load call for the package', () => {
  const source = artifact()
  assert.equal((source.match(/window\.__ModuleLoader__\.load\(/gu) ?? []).length, 1)
  assert.match(source, /^window\.__ModuleLoader__\.load\(\{/u)
  // 只取 load 调用头部的 id：包内打包进来的普通对象也可能有 `id: "…"` 字段（F009 的分组 / 能力目录踩过两次），不能按全文计数。
  const header = /^window\.__ModuleLoader__\.load\(\{\s*id:\s*"([^"]+)"/u.exec(source)
  assert.equal(header?.[1], manifest.name)
  assert.match(source, /factory:\s*\(require\)\s*=>\s*\{/u)
  assert.match(source, /return module\.exports;\s*\}\s*\}\);/u)
})

test('bundle format: every require() specifier is in the allowed external set', () => {
  const allowed = allowedExternals({ id: manifest.name, entry: 'src/client/index.ts', packageRoot })
  for (const specifier of requireSpecifiers(artifact())) {
    assert.ok(allowed.has(specifier), `require(${JSON.stringify(specifier)}) is not an allowed external`)
  }
})

test('bundle format: a platform module import stays external and builds', () => {
  const id = 'orkest-bundle-legal-fixture'
  const result = buildFixture(
    id,
    'import { makeObservable } from "@deepseek-ai/dsh-client-store"\n'
    + 'export const inject = ["slots"]\n'
    + 'export function apply(): void { void makeObservable }\n',
  )
  assert.equal(result.status, 0, result.output)
  assert.ok(result.code !== undefined, 'fixture produced no lib/client.js')
  assert.match(result.code as string, new RegExp(`id:\\s*"${id}"`, 'u'))
  assert.ok(requireSpecifiers(result.code as string).includes('@deepseek-ai/dsh-client-store'), result.code as string)
})

test('bundle format: an illegal @deepseek-ai value import fails the purity gate', () => {
  const result = buildFixture(
    'orkest-bundle-illegal-fixture',
    'import { nope } from "@deepseek-ai/dsh-not-a-platform-module"\n'
    + 'export const value = nope\n',
  )
  assert.notEqual(result.status, 0, `expected build failure, got:\n${result.output}`)
  assert.match(result.output, /client bundle purity/u)
  assert.match(result.output, /@deepseek-ai\/dsh-not-a-platform-module/u)
  assert.equal(result.code, undefined, 'illegal fixture must not emit an artifact')
})

test('bundle format: manifest external rows merge with explicit extras', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-externals-'))
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'orkest-externals-fixture',
      dsh: { client: { external: ['@deepseek-ai/dsh-client-ui-renderer'] } },
    }))
    const options = { id: 'orkest-externals-fixture', entry: 'x.ts', packageRoot: dir }
    const manifestsOnly = allowedExternals(options)
    assert.ok(manifestsOnly.has('@deepseek-ai/dsh-client-ui-renderer'), 'manifest row must stay external')

    const emptied = allowedExternals({ ...options, external: [] })
    assert.ok(emptied.has('@deepseek-ai/dsh-client-ui-renderer'), 'external: [] must not drop manifest rows')

    const merged = allowedExternals({ ...options, external: ['@deepseek-ai/dsh-extra'] })
    assert.ok(merged.has('@deepseek-ai/dsh-client-ui-renderer'), 'extras must not replace manifest rows')
    assert.ok(merged.has('@deepseek-ai/dsh-extra'), 'explicit extra must be external')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bundle format: a missing package.json fails loud', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-nomanifest-'))
  try {
    assert.throws(
      () => allowedExternals({ id: 'orkest-none', entry: 'x.ts', packageRoot: dir }),
      /no package\.json/u,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
