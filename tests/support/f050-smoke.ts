/** F050 真实冒烟支撑。门控前不启动任何 CLI；只读钥匙串 Label / Attributes / Modified，永不 GetSecret。 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import type { AgyApi } from './f050-api.ts'
import { load, temp } from './f050-harness.ts'

export function smokeGate(): string | undefined {
  if (process.env.ORKEST_SMOKE !== '1') return '未设 ORKEST_SMOKE=1：双账号真实冒烟跳过（不计为通过）'
  const binary = process.env.AGY_BIN
  if (binary ? !existsSync(binary) : !process.env.PATH?.split(':').some(p => existsSync(join(p, 'agy')))) return '本机没有 agy（AGY_BIN / PATH）：双账号真实冒烟跳过'
  const profile = process.env.ORKEST_AGY_PROFILE_DIR
  const id = process.env.ORKEST_AGY_EXTRA_ACCOUNT
  if (!profile) return '未设 ORKEST_AGY_PROFILE_DIR（两个已登录私有目录的数据根）：跳过'
  if (!id || !/^[a-z0-9-]{1,24}$/u.test(id) || id === 'default') return '缺少合规 ORKEST_AGY_EXTRA_ACCOUNT：跳过'
  for (const dir of [join(profile, 'orkest', 'agy-home', '.gemini'), join(profile, 'orkest', 'agy-accounts', id, '.gemini')]) {
    if (!existsSync(dir)) return `缺少已登录私有目录 ${dir}：跳过；不复制凭据`
  }
  return undefined
}

/** 仅非凭据文件内容摘要；凭据只记路径/权限/时间，禁止读取值或跟随符号链接。模拟用户目录无真实凭据。 */
export function snapshot(dir: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const secret = /oauth|token|credential|secret|keyring|auth[._-]|\.pem$|\.key$/iu
  const visit = (p: string) => {
    if (!existsSync(p)) return
    const stat = lstatSync(p); const rel = relative(dir, p)
    result[rel] = { mode: stat.mode, size: stat.size, mtimeMs: stat.mtimeMs }
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) { for (const name of readdirSync(p).sort()) visit(join(p, name)); return }
    if (stat.isFile() && !secret.test(rel)) result[rel] = { ...result[rel] as object, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') }
  }
  visit(dir)
  return result
}

/** Secret Service 公共元数据属性。gdbus 只读 Get，失败即测试失败，不能把不可观测当不变。 */
export function keyringMetadata(): Record<string, string> {
  const get = (path: string, iface: string, property: string) => execFileSync('gdbus', ['call', '--session', '--dest', 'org.freedesktop.secrets', '--object-path', path,
    '--method', 'org.freedesktop.DBus.Properties.Get', iface, property], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const paths = (text: string) => [...text.matchAll(/'(\/org\/freedesktop\/secrets\/[^']+)'/gu)].map(m => m[1]!)
  const out: Record<string, string> = {}
  const collections = paths(get('/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'Collections'))
  for (const collection of collections) {
    const items = paths(get(collection, 'org.freedesktop.Secret.Collection', 'Items'))
    for (const item of items) for (const property of ['Label', 'Attributes', 'Modified']) out[`${item}:${property}`] = get(item, 'org.freedesktop.Secret.Item', property)
  }
  return out
}
export async function smokePair(t: TestContext) {
  const { makeRunner } = await import('../smoke/f002-harness.ts')
  const { simulateUserHome } = await import('../smoke/support/agy-smoke.ts')
  const originalHome = process.env.HOME
  const originalDshHome = process.env.DSH_HOME
  const userHome = simulateUserHome()
  t.after(() => { rmSync(userHome, { recursive: true, force: true }) })
  process.env.DSH_HOME = temp(t, 'dsh-home')
  t.after(() => { if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome; if (originalDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalDshHome })
  const profileDir = resolve(process.env.ORKEST_AGY_PROFILE_DIR!)
  const id = process.env.ORKEST_AGY_EXTRA_ACCOUNT!
  const api = await load<AgyApi>('packages/executor-agy/src/index.ts', ['createAgyAdapter'])
  const env = makeRunner('f050-smoke')
  const common = { runner: env.runner, profileDir, userHome, ...(process.env.AGY_BIN ? { binary: process.env.AGY_BIN } : {}) }
  const a = api.createAgyAdapter(common)
  const b = api.createAgyAdapter({ ...common, accountId: id, label: '冒烟额外账号' })
  t.after(async () => { await a.disposeProcesses(); await b.disposeProcesses(); await env.dispose() })
  const dirs = [join(profileDir, 'orkest', 'agy-home', '.gemini'), join(profileDir, 'orkest', 'agy-accounts', id, '.gemini')]
  const watched = [join(userHome, '.gemini'), join(originalHome ?? userHome, '.config', 'antigravity'), join(originalHome ?? userHome, '.cache', 'antigravity')]
  const outside = watched.map(snapshot)
  const keyring = keyringMetadata()
  const before = await Promise.all([a, b].map(async h => h.profile.runtimeInfo(await h.profile.probe())))
  if (before.some(i => i.state !== 'online')) { t.skip('两个私有目录未全部登录或未完成引导：只读探测未在线，不读取/复制凭据'); return undefined }
  return { a, b, dirs, before, watched, outside, keyring }
}
