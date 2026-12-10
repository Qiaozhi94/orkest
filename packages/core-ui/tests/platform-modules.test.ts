import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface Snapshot {
  readonly dshVersion: string
  readonly platformModules: readonly string[]
  readonly preloadedClientExternals: readonly string[]
}

const require = createRequire(import.meta.url)
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const snapshot = JSON.parse(
  readFileSync(join(repoRoot, 'build/platform-modules.json'), 'utf8'),
) as Snapshot
const rootManifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
  readonly orkest?: { readonly dsh?: { readonly version?: string } }
}

/**
 * Read the frozen module table from the installed `@deepseek-ai/dsh-web-frontend`
 * dist bundle. The table is a flat minified object literal; the layout renderer
 * and its `"react/jsx-runtime"` entry anchor the parse.
 * @returns the module specifiers, or undefined when the bundle is unavailable.
 */
const installedPlatformModules = (): readonly string[] | undefined => {
  let dist: string
  try {
    dist = join(dirname(require.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist/assets')
  } catch {
    return undefined
  }
  for (const file of readdirSync(dist).filter((name) => name.endsWith('.js'))) {
    const js = readFileSync(join(dist, file), 'utf8')
    const anchor = js.indexOf('"react/jsx-runtime"')
    if (anchor < 0) continue
    const open = js.lastIndexOf('{', anchor)
    const close = js.indexOf('}', anchor)
    const body = js.slice(open + 1, close)
    return [...body.matchAll(/"([^"]+)"\s*:|([A-Za-z_$][\w$]*)\s*:/gu)].map(
      (match) => (match[1] ?? match[2]) as string,
    )
  }
  return undefined
}

/**
 * Read `PLATFORM_MODULES` from a read-only dsh source mirror (ADR-0004 layer 2).
 * @param mirrorRoot - mirror repository root.
 * @returns the module specifiers.
 */
const mirrorPlatformModules = (mirrorRoot: string): readonly string[] => {
  const source = readFileSync(join(mirrorRoot, 'packages/client/web/src/platform.ts'), 'utf8')
  const match = /export const PLATFORM_MODULES = \[([\s\S]*?)\]/u.exec(source)
  assert.ok(match !== null, 'mirror platform.ts has no PLATFORM_MODULES array')
  return [...(match[1] as string).matchAll(/'([^']+)'/gu)].map((entry) => entry[1] as string)
}

const sorted = (values: readonly string[]): readonly string[] => [...values].sort()

test('platform snapshot: version is pinned to the repo dsh version', () => {
  assert.equal(snapshot.dshVersion, '0.2.2-rc.5')
  assert.equal(rootManifest.orkest?.dsh?.version, snapshot.dshVersion)
  assert.ok(snapshot.platformModules.length > 0, 'platformModules must not be empty')
  assert.ok(Array.isArray(snapshot.preloadedClientExternals))
})

test('platform snapshot: matches the installed dsh frontend module table', () => {
  const installed = installedPlatformModules()
  assert.ok(installed !== undefined, 'could not read @deepseek-ai/dsh-web-frontend dist module table')
  assert.deepEqual(sorted(snapshot.platformModules), sorted(installed as readonly string[]))
})

test('platform snapshot: matches a dsh source mirror when DSH_MIRROR is set', (t) => {
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined || !existsSync(join(mirror, 'packages/client/web/src/platform.ts'))) {
    t.skip('DSH_MIRROR is not set to a dsh source checkout')
    return
  }
  assert.deepEqual(sorted(snapshot.platformModules), sorted(mirrorPlatformModules(mirror)))
})
