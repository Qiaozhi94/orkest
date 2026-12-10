import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface Manifest {
  readonly name?: string
  readonly main?: string
  readonly types?: string
  readonly exports?: Record<string, unknown>
  readonly files?: string[]
  readonly dsh?: { readonly client?: { readonly platform?: string } }
  readonly peerDependencies?: Record<string, string>
}

interface TargetDeclaration {
  readonly trail: string
  readonly target: string
}

const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url))
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest

const exportEntry = (key: string): Record<string, string> => {
  const entry = manifest.exports?.[key]
  assert.ok(entry !== null && typeof entry === 'object', `exports["${key}"] must be an object`)
  return entry as Record<string, string>
}

/** 递归收集 exports 条目下每个条件键（types/import/require/default…）声明的目标。 */
const collectTargets = (value: unknown, trail: string): TargetDeclaration[] => {
  if (typeof value === 'string') return [{ trail, target: value }]
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, nested]) => collectTargets(nested, `${trail}.${key}`))
  }
  return []
}

const dshPeers = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(manifest.peerDependencies ?? {}).filter(([name]) => name.startsWith('@deepseek-ai/dsh-')),
  )

test('manifest: package name is the Orkest scope', () => {
  assert.equal(manifest.name, '@qiaozhi/orkest-core-ui')
})

test('manifest: declares the dsh web client half', () => {
  assert.equal(manifest.dsh?.client?.platform, 'web')
})

test('manifest: exports ./client as lib/client.js', () => {
  const client = exportEntry('./client')
  assert.equal(client.default, './lib/client.js')
})

test('manifest: 每个声明的入口目标（exports 各条件键 + 顶层 main/types）都真实存在', () => {
  // 该测试锁住 C-02/E-08 类问题：manifest 曾声明 `exports.*.types → lib/types/**` 与顶层
  // `types`，而两份 tsdown 配置都是 `dts: false`，目录根本不存在。遍历**所有**条件键，
  // 不只看 `default`——否则真正的缺陷字段（types）不会被抓到（E-28 变异证伪）。
  const declarations: TargetDeclaration[] = []
  if (manifest.main !== undefined) declarations.push({ trail: 'main', target: manifest.main })
  if (manifest.types !== undefined) declarations.push({ trail: 'types', target: manifest.types })
  for (const [key, entry] of Object.entries(manifest.exports ?? {})) {
    declarations.push(...collectTargets(entry, `exports["${key}"]`))
  }
  assert.ok(declarations.length > 0, '必须声明至少一个入口目标')

  for (const { trail, target } of declarations) {
    // 归一化后再校验。顶层 `main` / `types` 按 npm 惯例**不带** `./`——E-08 的原始形态就是
    // `"types": "lib/types/index.d.ts"`——所以不能只认 `./` 前缀，否则这两个字段整批被放行
    // （E-43 变异证伪：把 main/types 指向不存在的产物，26 条测试仍全绿）。
    // 这里的每个目标都是包内相对路径；只有带协议的 URL（`node:` 等）不是产物声明。
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) continue
    const relative = target.replace(/^\.\//, '')
    const exists = existsSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)))
    assert.ok(exists, `${trail} → ${target} 的产物必须存在（先跑 build:client）`)
  }
})

test('manifest: files publishes the client artifact', () => {
  assert.ok(Array.isArray(manifest.files), 'files must be an array')
  assert.ok(manifest.files?.includes('lib/client.js'), 'files must include lib/client.js')
  assert.ok(manifest.files?.includes('lib/index.js'), 'files must include the host half lib/index.js')
})

test('manifest: every @deepseek-ai peer is an exact version (TR-004)', () => {
  const peers = Object.entries(manifest.peerDependencies ?? {}).filter(([name]) =>
    name.startsWith('@deepseek-ai/'),
  )
  assert.ok(peers.length > 0, 'at least one @deepseek-ai peerDependency is required')
  for (const [name, range] of peers) {
    assert.doesNotMatch(range, /[\^~><=*xX|]|\s|-\s/, `${name} must use an exact version, got ${range}`)
  }
})

test('manifest: dsh client packages pin the repo dsh version (TR-004；F052 起钉住值只读根 orkest.dsh.version)', () => {
  const pinned = (JSON.parse(readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version
  const dsh = dshPeers()
  assert.ok(Object.keys(dsh).length > 0, 'at least one @deepseek-ai/dsh-* peer is required')
  for (const [name, version] of Object.entries(dsh)) {
    assert.equal(version, pinned, `${name} must pin the repo dsh version`)
  }
})

test('manifest: does not ship dsh packages as runtime dependencies', () => {
  const deps = (manifest as { dependencies?: Record<string, string> }).dependencies ?? {}
  for (const name of Object.keys(deps)) {
    assert.ok(!name.startsWith('@deepseek-ai/'), `${name} must be a peerDependency, not a dependency`)
  }
})
