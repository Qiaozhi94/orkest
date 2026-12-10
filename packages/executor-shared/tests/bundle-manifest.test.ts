/**
 * F013 T002（`FR-009`、`IR-003`）—— Orkest 可选插件以 bundle 层装入：每个包自带 `dsh.bundle`，插入的行与
 * `bundle/optional-bundles.json` 一致，行 id 与旧 `dogfood.patch.yml` 一致（迁移过去的用户层配置才对得上）。
 *
 * 执行器共享层的 bundle 一并插入 runner-local 那一行，所以它必须依赖 runner-local（bundle 的依赖闭包才解析得到，T001 ②）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const ROOT = new URL('../../../', import.meta.url)
interface Row { readonly id: string; readonly name: string }
interface Entry { readonly package: string; readonly dir: string; readonly rows: readonly Row[] }
const manifest = JSON.parse(readFileSync(new URL('bundle/optional-bundles.json', ROOT), 'utf8')) as { bundles: readonly Entry[] }

/** 只认 bundle patch 的简单形状：`- insert:` 下的 `- id:` / `name:` 对。 */
function insertedRows(text: string): Row[] {
  const rows: Row[] = []
  let id: string | undefined
  for (const line of text.split('\n')) {
    const idm = /^\s+- id:\s*(\S+)\s*$/u.exec(line)
    if (idm !== null) { id = idm[1]; continue }
    const nm = /^\s+name:\s*'?([^'\s]+)'?\s*$/u.exec(line)
    if (nm !== null && id !== undefined) { rows.push({ id, name: nm[1] as string }); id = undefined }
  }
  return rows
}

test('清单里每个包都声明 dsh.bundle，patch 随包发布，插入的行与清单一致', () => {
  assert.ok(manifest.bundles.length >= 7) // F041：执行器共享层并入 Core，可选 bundle 少一个
  for (const entry of manifest.bundles) {
    const pkg = JSON.parse(readFileSync(new URL(`${entry.dir}/package.json`, ROOT), 'utf8')) as {
      name: string; files?: string[]; exports?: Record<string, unknown>; dsh?: { bundle?: { patch?: string } }
    }
    assert.equal(pkg.name, entry.package, entry.dir)
    assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml', `${entry.package} 声明 dsh.bundle`)
    assert.ok(pkg.files?.includes('cordis.patch.yml'), `${entry.package} 发布 patch`)
    assert.equal(pkg.exports?.['./cordis.patch.yml'], './cordis.patch.yml', `${entry.package} 导出 patch`)
    const patch = new URL(`${entry.dir}/cordis.patch.yml`, ROOT)
    assert.ok(existsSync(patch), `${entry.dir}/cordis.patch.yml`)
    const text = readFileSync(patch, 'utf8')
    assert.match(text, /^- insert:$/mu)
    assert.deepEqual(insertedRows(text), entry.rows.map(r => ({ ...r })), `${entry.package} 插入的行`)
  }
})

test('行 id 与旧日用模板一致：模板里的每一个 Orkest 可选插件行都有归属的 bundle（F041 起执行器共享层两行归 Core）', () => {
  const core = insertedRows(readFileSync(new URL('bundle/cordis.patch.yml', ROOT), 'utf8')).map(r => r.id)
  const owned = new Set([...manifest.bundles.flatMap(b => b.rows.map(r => r.id)), ...core])
  const legacy = ['orkest-runner-local', 'orkest-executor-shared', 'orkest-executor-codex', 'orkest-executor-claude-code',
    'orkest-executor-opencode', 'orkest-executor-zcode', 'orkest-artifact', 'orkest-evidence', 'orkest-notify']
  assert.deepEqual(legacy.filter(id => !owned.has(id)), [])
})

test('执行器共享层依赖 runner-local（bundle 一并插 runner 行，依赖闭包要解析得到）', () => {
  const pkg = JSON.parse(readFileSync(new URL('packages/executor-shared/package.json', ROOT), 'utf8')) as { dependencies?: Record<string, string> }
  assert.equal(pkg.dependencies?.['@qiaozhi/orkest-runner-local'], 'workspace:^')
})

test('Core 不在可选清单里（Core 由 bundle/ 作为不可拆的一层装入，ADR-0006）', () => {
  assert.equal(manifest.bundles.some(b => b.package === '@qiaozhi/orkest-core' || b.rows.some(r => r.id.startsWith('orkest-core-'))), false)
})

test('F041（design §2.4）：执行器共享层并入 Core——Core 依赖并插入 runner-local / executor-shared / executor-dsh-native 三行；可选清单里没有共享层；共享层包不再声明 dsh.bundle', () => {
  const core = JSON.parse(readFileSync(new URL('bundle/package.json', ROOT), 'utf8')) as { dependencies?: Record<string, string> }
  for (const name of ['@qiaozhi/orkest-runner-local', '@qiaozhi/orkest-executor-shared', '@qiaozhi/orkest-executor-dsh-native']) assert.equal(core.dependencies?.[name], 'workspace:^', name)
  const rows = insertedRows(readFileSync(new URL('bundle/cordis.patch.yml', ROOT), 'utf8'))
  for (const id of ['orkest-runner-local', 'orkest-executor-shared', 'orkest-executor-dsh-native']) assert.ok(rows.some(r => r.id === id), id)
  assert.equal(manifest.bundles.some(b => b.package === '@qiaozhi/orkest-executor-shared' || b.rows.some(r => r.id === 'orkest-executor-shared' || r.id === 'orkest-runner-local')), false)
  const shared = JSON.parse(readFileSync(new URL('packages/executor-shared/package.json', ROOT), 'utf8')) as { dsh?: unknown }
  assert.equal(shared.dsh, undefined, '不再是 bundle：dsh plugin add 不会把它自动加成 bundle 层（否则与 Core 重复插行）')
})
