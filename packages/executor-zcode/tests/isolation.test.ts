/**
 * F008 FR-012 / AC-012 / CLAUDE.md 静默失效第 16 条 / 开发期决策 D3 —— 成员隔离：
 * - `toolDenylist`（`ReadSessionContext` + `Cron*`）与调用方取并集、去不掉，出现在 create / resume / 每次 send；
 * - `ZCODE_MESSAGE_ENABLED=0` 与 `ZCODE_SESSION_DB_PATH` 最后合并，调用方 env 顶不掉；
 * - 私有库每个成员进程一个新文件；拉起后、首个 `session/create` 前确认文件出现，未出现即 `protocol` 失败并结束进程（Q14B 正反两组作固件）；
 *   目录里旧库文件（含未登记会话）不影响新进程；
 * - 运行期 `ReadSessionContext` 调用即 `protocol` 失败并结束进程组（Q2 对照组固件）；
 * - 私有库目录取配置或 profile 数据根（0700），都没有即拒绝拉起；启动清理按 mtime、跳过本实例活着的进程、不碰别的文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { SESSION_DB_SUBDIR, sessionDbRootOf } from '../src/index.ts'
import { MESSAGE_ENABLED_ENV, PRIVATE_DB_SUFFIX, SESSION_DB_PATH_ENV, ZCODE_DENIED_TOOLS, mergeDenylist, sweepPrivateDbs, withZcodeIsolation } from '../src/isolation.ts'
import { evidenceEvents } from './support/fake-zcode.ts'
import { SHIM_FS, harness, openReady } from './support/harness.ts'
import { ZcodeAdapter } from '../src/adapter.ts'

test('denylist：包内常量含 ReadSessionContext 与全部 Cron*；与调用方取并集，调用方去不掉', () => {
  assert.deepEqual([...ZCODE_DENIED_TOOLS], ['ReadSessionContext', 'CronCreate', 'CronUpdate', 'CronDelete', 'CronList'])
  assert.deepEqual(mergeDenylist(['WebFetch', 'CronList']), [...ZCODE_DENIED_TOOLS, 'WebFetch'])
  assert.deepEqual(mergeDenylist([]), [...ZCODE_DENIED_TOOLS])
  assert.ok(Object.isFrozen(ZCODE_DENIED_TOOLS))
})

test('env：隔离项最后合并，调用方给的 ZCODE_MESSAGE_ENABLED=1 / ZCODE_SESSION_DB_PATH 被顶掉', () => {
  const env = withZcodeIsolation('/p/new.db', { [MESSAGE_ENABLED_ENV]: '1', [SESSION_DB_PATH_ENV]: '/user/default.db', KEEP: 'x' })
  assert.deepEqual(env, { KEEP: 'x', [MESSAGE_ENABLED_ENV]: '0', [SESSION_DB_PATH_ENV]: '/p/new.db' })
})

test('拉起的成员进程：env 带隔离项（调用方顶不掉）；每个成员进程一个新库文件；create / 每次 send 都带 denylist', async () => {
  const h = harness()
  const a = await openReady(h, { env: { [MESSAGE_ENABLED_ENV]: 'true', [SESSION_DB_PATH_ENV]: '/home/u/.zcode/default.db' } })
  const b = await openReady(h)
  const [envA, envB] = h.runner.spawns.filter(s => s.env?.[SESSION_DB_PATH_ENV] !== undefined).map(s => s.env ?? {})
  assert.equal(envA?.[MESSAGE_ENABLED_ENV], '0')
  assert.ok(envA?.[SESSION_DB_PATH_ENV]?.startsWith(h.root))
  assert.ok(envA?.[SESSION_DB_PATH_ENV]?.endsWith(PRIVATE_DB_SUFFIX))
  assert.notEqual(envA?.[SESSION_DB_PATH_ENV], envB?.[SESSION_DB_PATH_ENV], '每个成员进程一个新文件')
  await a.session.continue('一')
  a.proc.event('turn.completed', {})
  await a.seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'idle'))
  await a.session.continue('二')
  for (const m of [...a.proc.requests('session/create'), ...a.proc.requests('session/send')]) assert.deepEqual(m.params?.['toolDenylist'], [...ZCODE_DENIED_TOOLS])
  assert.equal(a.proc.requests('session/send').length, 2)
  await a.session.dispose()
  await b.session.dispose()
})

test('私有库正向核验（Q14B 固件：设变量一拉起即出现、不设始终不出现）：未出现即 protocol 失败、不发 session/create、结束进程', async () => {
  const signal = readFileSync(new URL('./fixtures/evidence/gate-q14b-private-db-signal.log', import.meta.url), 'utf8')
  assert.match(signal, /"variant":"with-env","afterSpawn":true/u)
  assert.match(signal, /"variant":"without-env","afterSpawn":false/u)
  const ok = harness()
  const good = await openReady(ok)
  assert.equal(good.seen.events.some(e => e.kind === 'error'), false)
  await good.session.dispose()

  const h = harness({ timeouts: { privateDbMs: 100 } })
  h.runner.onSpawn = proc => { proc.createsPrivateDb = false }
  const { proc, seen } = await openReady(h, { prompt: 'x' })
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /私有会话库未生效/u)
  assert.equal(proc.requests('session/create').length, 0)
  await seen.waitFor(() => proc.exited)
})

test('目录里已有旧库文件（含未登记会话）：新进程用新文件名，照常可用', async () => {
  const h = harness()
  writeFileSync(join(h.root, `local-1-dead-1${PRIVATE_DB_SUFFIX}`), 'old sessions')
  const { session, seen } = await openReady(h)
  assert.equal(seen.events.some(e => e.kind === 'error'), false)
  await session.dispose()
})

test('运行期核验（Q2 对照组固件）：出现 ReadSessionContext 即 protocol 失败、结束进程组，先于工具结果', async () => {
  const h = harness()
  const { proc, seen } = await openReady(h, { prompt: '读别的会话' })
  for (const params of evidenceEvents('gate-q2-control.log')) proc.push({ method: 'session/event', params: { ...params, sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3' } })
  await seen.waitFor(events => events.some(e => e.kind === 'error'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /ReadSessionContext/u)
  const errorAt = seen.events.indexOf(error)
  assert.equal(seen.events.slice(0, errorAt).some(e => e.kind === 'tool_result'), false, '核验先于工具结果')
  await seen.waitFor(() => proc.exited)
})

/** Q2 对照组日志里的单帧（F008-CODE-002）：只推这一帧，另外两帧都不出现。 */
function q2Frame(type: string, kind: string): Record<string, unknown> {
  const frame = evidenceEvents('gate-q2-control.log').find(p => p['type'] === type && (p['payload'] as { kind?: unknown } | undefined)?.kind === kind)
  assert.ok(frame !== undefined, `Q2 对照组日志里应有 ${type}{${kind}}`)
  return frame
}

for (const [type, kind] of [['model.streaming', 'tool_call'], ['tool.updated', 'scheduled']] as const) {
  test(`运行期核验单帧（F008-CODE-002）：只来一帧 ${type}{${kind}}（toolName = ReadSessionContext）也判失效——protocol、结束进程组`, async () => {
    const h = harness()
    const { proc, seen } = await openReady(h, { prompt: '读别的会话' })
    proc.push({ method: 'session/event', params: { ...q2Frame(type, kind), sessionId: 'sess_4a1c0e5f-25c5-4b28-96c0-e44bc4493fb3' } })
    await seen.waitFor(events => events.some(e => e.kind === 'error'))
    const error = seen.events.find(e => e.kind === 'error')
    assert.ok(error?.kind === 'error')
    assert.equal(error.code, 'protocol')
    assert.match(error.message, /ReadSessionContext/u)
    await seen.waitFor(() => proc.exited)
  })
}

test('D3：私有库目录取配置，否则 profile 数据根下 orkest/zcode-sessions；都没有即拒绝拉起成员（不退回临时目录）', async () => {
  const ctx = (dir?: string) => ({ get: () => (dir === undefined ? undefined : { dir }) }) as never
  assert.equal(sessionDbRootOf(ctx('/p'), { sessionDbRoot: '/custom' }), '/custom')
  assert.equal(sessionDbRootOf(ctx('/p'), {}), join('/p', SESSION_DB_SUBDIR))
  assert.equal(sessionDbRootOf(ctx(), {}), undefined)
  const h = harness()
  const bare = new ZcodeAdapter({ runner: h.runner, spawn: () => { throw new Error('不应拉起') }, fs: SHIM_FS, pathEnv: '/opt/node/bin', home: mkdtempSync(join(tmpdir(), 'orkest-zcode-home-')) })
  await assert.rejects(bare.open({ executionId: 'e', workspace: '/tmp/ws', prompt: 'x' }), (e: unknown) => e instanceof ExecutorServiceError && /私有会话库目录未配置/u.test(e.message))
})

test('D3：目录建成 0700；启动清理按 mtime 删 7 天前的残留（含旁文件）、跳过本实例活着的进程、不碰别的文件', async () => {
  const h = harness({ sessionDbRoot: join(mkdtempSync(join(tmpdir(), 'orkest-zcode-root-')), 'zcode-sessions') })
  const { session } = await openReady(h)
  assert.equal(statSync(h.root).mode & 0o777, 0o700)
  const old = Date.now() / 1000 - 8 * 24 * 3600
  const stale = join(h.root, `local-x-1${PRIVATE_DB_SUFFIX}`)
  const fresh = join(h.root, `local-x-2${PRIVATE_DB_SUFFIX}`)
  const foreign = join(h.root, 'notes.txt')
  for (const f of [stale, `${stale}-wal`, fresh, foreign]) writeFileSync(f, '')
  for (const f of [stale, `${stale}-wal`, foreign]) utimesSync(f, old, old)
  const live = [...h.adapter.live][0]
  assert.ok(live !== undefined)
  utimesSync(live, old, old)
  const removed = await sweepPrivateDbs(h.root, { live: h.adapter.live })
  assert.deepEqual(removed.sort(), [`local-x-1${PRIVATE_DB_SUFFIX}`, `local-x-1${PRIVATE_DB_SUFFIX}-wal`])
  assert.ok(existsSync(fresh) && existsSync(foreign) && existsSync(live), '新残留、别的文件、活着的库都不删')
  await session.dispose()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(readdirSync(h.root).includes(live.slice(h.root.length + 1)), false, '正常释放删库')
})

test('F008-CODE-008：进程异常退出后私有库保留——之后的释放（dispose）不再按正常释放删库', async () => {
  const h = harness({ sessionDbRoot: join(mkdtempSync(join(tmpdir(), 'orkest-zcode-crash-')), 'zcode-sessions') })
  const { session, proc } = await openReady(h)
  const db = [...h.adapter.live][0]
  assert.ok(db !== undefined)
  proc.kill(null)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(h.adapter.live.has(db), false, '退出即不再是活库（下次启动可按 7 天清理）')
  await session.dispose()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(existsSync(db), true, '异常退出的库留给排查')
})

test('F008-CODE-008：清扫按主库与旁文件的最新 mtime 整组判断——主库旧但 -wal 新（别的实例还在写）不删', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orkest-zcode-sweep-'))
  const old = Date.now() / 1000 - 8 * 24 * 3600
  const busy = join(root, `other-a-1${PRIVATE_DB_SUFFIX}`)
  const dead = join(root, `other-a-2${PRIVATE_DB_SUFFIX}`)
  for (const f of [busy, `${busy}-wal`, dead, `${dead}-wal`]) writeFileSync(f, '')
  for (const f of [busy, dead, `${dead}-wal`]) utimesSync(f, old, old)
  const removed = await sweepPrivateDbs(root)
  assert.deepEqual(removed.sort(), [`other-a-2${PRIVATE_DB_SUFFIX}`, `other-a-2${PRIVATE_DB_SUFFIX}-wal`])
  assert.ok(existsSync(busy) && existsSync(`${busy}-wal`))
})

test('D3：插件卸载（dsh 正常关停）回收进程并删掉它们的私有库', async () => {
  const { createZcodeAdapter } = await import('../src/index.ts')
  const root = mkdtempSync(join(tmpdir(), 'orkest-zcode-unload-'))
  const h = harness({ sessionDbRoot: root })
  const handle = createZcodeAdapter({ runner: h.runner, sessionDbRoot: root, fs: SHIM_FS, pathEnv: '/opt/node/bin', home: mkdtempSync(join(tmpdir(), 'orkest-zcode-home-')) })
  const session = await handle.adapter.open({ executionId: 'e', workspace: '/tmp/ws', prompt: '' })
  const db = [...handle.adapter.live][0]
  assert.ok(db !== undefined)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(existsSync(db), true)
  await handle.disposeProcesses()
  assert.equal(existsSync(db), false)
  void session
})
