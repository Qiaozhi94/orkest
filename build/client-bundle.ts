/**
 * Shared Orkest client-bundle build config.
 *
 * Mirrors the artifact contract of the dsh client preset
 * (`deepseek-harness/packages/client/tsdown.client.ts`): a CJS browser bundle
 * wrapped as `window.__ModuleLoader__.load({ id, factory })`, where the only
 * `require()` specifiers are the dsh platform module table plus the package's
 * own `dsh.client.external` requests. Everything else is inlined, and any other
 * `@deepseek-ai/*` value import fails the build (purity gate).
 *
 * Reuse: a package's `tsdown.config.ts` calls
 * `clientBundle({ id, entry })` and nothing else.
 * @module orkest/build/client-bundle
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UserConfig } from 'tsdown'

/** The file's own directory, stable across tsdown config loading. */
const BUILD_DIR = dirname(fileURLToPath(import.meta.url))

interface PlatformSnapshot {
  readonly dshVersion: string
  readonly platformModules: readonly string[]
  readonly preloadedClientExternals: readonly string[]
}

const snapshot = JSON.parse(
  readFileSync(resolve(BUILD_DIR, 'platform-modules.json'), 'utf8'),
) as PlatformSnapshot

/** Module-table specifiers every dsh client bundle may require. */
export const PLATFORM_MODULES: readonly string[] = snapshot.platformModules

/** Client-bundle specifiers the dsh parser preloads (empty through 0.2.2-rc.5). */
export const PRELOADED_CLIENT_EXTERNALS: readonly string[] = snapshot.preloadedClientExternals

/** dsh version this snapshot was taken from. */
export const DSH_VERSION: string = snapshot.dshVersion

/**
 * Contract layers and pure folds a client bundle may inline: browser-safe
 * values with no runtime identity to share. Kept byte-for-byte in sync with
 * the dsh purity gate (`packages/client/tsdown.client.ts:85` at the pinned
 * dsh tag; `packages/core-ui/tests/inline-safe.test.ts` compares it when `DSH_MIRROR` is set).
 */
export const INLINE_SAFE =
  /^(?:@deepseek-ai\/dsh-(?:file-reference|fs-patch|session|llm|tools|brand|official-bundles|deque|output-retention|typert-protocol|util-crypto|util-time|util-values|util-workspace-path)(?:\/|$)|@deepseek-ai\/dsh-util-file-drag$|@deepseek-ai\/dsh-token-meter\/client$|@deepseek-ai\/dsh-commands\/builtin$|@deepseek-ai\/dsh-native-command\/types$|@deepseek-ai\/dsh-host-open-in-app\/shared$|@deepseek-ai\/dsh-plugin-manager\/registry$|@deepseek-ai\/dsh-agent-preset-registry\/display$|@deepseek-ai\/dsh-api-workspace-controller\/default-workspace$|@deepseek-ai\/dsh-spill-policy\/notice$)/

/** Vendored framework libraries (rescoped into `@deepseek-ai`) that inline. */
const VENDORED_LIBRARY = /^@deepseek-ai\/(cosmokit|schemastery)(\/|$)/

/** Generated descriptor/codec contributions with no shared runtime identity. */
const GENERATED_REMOTE = /^@deepseek-ai\/dsh-[a-z0-9]+(?:-[a-z0-9]+)*\/remote$/

/** Options for {@link clientBundle}. */
export interface ClientBundleOptions {
  /** Package name, stamped into the wrapper `id` and style tags. */
  readonly id: string
  /** Entry module, relative to `packageRoot` (or absolute). */
  readonly entry: string
  /** Package root holding `package.json`; defaults to the build cwd. */
  readonly packageRoot?: string
  /** Extra specifiers to keep external beyond the platform snapshot. */
  readonly external?: readonly string[]
  /** Output directory; defaults to `lib`. */
  readonly outDir?: string
  /** Emit `client.js.map`; defaults to `true`. */
  readonly sourcemap?: boolean
}

/**
 * The allowed external set for one package: platform baseline plus the
 * package's own requested rows.
 * @param options - package id and explicit extra requests.
 * @returns the exact specifier set that may appear as `require(...)`.
 */
export function allowedExternals(options: ClientBundleOptions): ReadonlySet<string> {
  // Contract: manifest rows are always external; `options.external` only adds to
  // them. Mirrors dsh's `clientExternals` (tsdown.client.ts:413).
  const requested = [...readManifestExternal(options), ...(options.external ?? [])]
  return new Set([...PLATFORM_MODULES, ...PRELOADED_CLIENT_EXTERNALS, ...requested])
}

/**
 * Build the tsdown config for one package's browser half.
 * @param options - package id, entry, and optional overrides.
 * @returns a single tsdown config producing `lib/client.js`.
 */
export function clientBundle(options: ClientBundleOptions): UserConfig {
  const externals = allowedExternals(options)
  const outDir = options.outDir ?? 'lib'
  return {
    name: `${options.id}/client`,
    entry: { client: options.entry },
    outDir,
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: options.sourcemap ?? true,
    clean: false,
    deps: {
      neverBundle: (specifier: string) => externals.has(specifier),
      alwaysBundle: (specifier: string) => !externals.has(specifier),
    },
    inputOptions: {
      resolve: {
        conditionNames: ['production', 'browser', 'import', 'module', 'default'],
      },
      // 解析不了的 import 必须当场失败：rolldown 默认只警告并把它当外部依赖，产物里留下一个浏览器
      // 模块表里没有的 require()，到运行时才炸（F003 T041 实测：生成的 /remote 引用的 zod 没装时就是这样）。
      onLog(level: string, log: { code?: string; message: string }, handler: (...args: never[]) => void) {
        if (log.code === 'UNRESOLVED_IMPORT') throw new Error(`client bundle: ${log.message}`)
        ;(handler as (level: string, log: unknown) => void)(level, log)
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production' }),
    },
    plugins: [purityGate(options.id, externals)],
    outputOptions: {
      entryFileNames: 'client.js',
      sourcemapExcludeSources: false,
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(options.id)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  }
}

/** The build-time mirror of the dsh module-edge rules. */
function purityGate(id: string, externals: ReadonlySet<string>) {
  return {
    name: 'dsh-client-bundle-purity',
    resolveId(source: string) {
      if (!source.startsWith('@deepseek-ai/')) return null
      if (externals.has(source)) return null
      if (VENDORED_LIBRARY.test(source)) return null
      if (INLINE_SAFE.test(source) || GENERATED_REMOTE.test(source)) return null
      throw new Error(
        `client bundle purity: "${source}" is not in the default client externals or ${id}'s dsh.client.external, an inline-safe wire layer, or a generated /remote contribution — `
        + 'cross-plugin value imports are forbidden; declare a non-default module request or collaborate through cordis services '
        + '(type-only imports are erased and never reach this gate)',
      )
    },
  }
}

/** Read `dsh.client.external` from the package manifest, validating the id. */
function readManifestExternal(options: ClientBundleOptions): readonly string[] {
  const packageRoot = options.packageRoot ?? process.cwd()
  const manifestPath = resolve(packageRoot, 'package.json')
  if (!existsSync(manifestPath)) {
    // Fail loud like dsh's `workspaceManifest` (tsdown.client.ts:367); silently
    // continuing would emit a bundle missing the package's own module requests.
    throw new Error(`client bundle: no package.json at ${manifestPath} — pass packageRoot or build from the package directory`)
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    readonly name?: string
    readonly dsh?: { readonly client?: { readonly external?: unknown } }
  }
  if (manifest.name !== options.id) {
    throw new Error(`client bundle: ${manifestPath} declares ${String(manifest.name)}, expected ${options.id}`)
  }
  const external = manifest.dsh?.client?.external
  if (external === undefined) return []
  if (!Array.isArray(external) || external.some((entry) => typeof entry !== 'string')) {
    throw new Error(`client bundle: ${options.id}.dsh.client.external must be a string array`)
  }
  return external as string[]
}
