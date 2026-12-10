/**
 * F040 T008 / FR-003 / AC-004 / AC-008 / TR-001 —— 只读深度探测：
 * 逐模型切换读 `thought_level`、剔除 `default` 存缓存；不发对话（类型上没有 prompt）；会话 id 在 `session/new` 返回即记下，
 * 读完 / 超时 / 异常三条路径都删（2.x ACP `session/delete`；1.x 与进程已死时 `opencode session delete <id> --pure|--standalone`），
 * 删不掉保留记录、下次补删；单飞；版本不符即失败；一行运行日志。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { SESSION_ID } from '../../executor-acp/tests/support/fake-agent.ts'
import { EffortCatalog, PROBE_DELETE_MAX_ATTEMPTS, memoryEffortStore, sessionDeleteArgs } from '../src/index.ts'
import type { ProbeLaunch } from '../src/index.ts'
import { EFFORTS, effortAgent, optionsFor } from './support/effort-fixture.ts'
import { FakeRunner } from './support/fake-runner.ts'

const MODELS = Object.keys(EFFORTS)
const launchOf = (major: 1 | 2): (() => Promise<ProbeLaunch>) => async () => ({ major, binary: '/usr/local/bin/opencode', argv: ['/usr/local/bin/opencode', 'acp'], env: { ISOLATED: '1' }, cwd: '/tmp/orkest-opencode-probe-test' })

function setup(major: 1 | 2, options: Parameters<typeof effortAgent>[2] = {}): { runner: FakeRunner; store: ReturnType<typeof memoryEffortStore>; catalog: EffortCatalog; logs: string[] } {
  const runner = new FakeRunner()
  runner.onSpawn = proc => { effortAgent(proc, major, options) }
  const store = memoryEffortStore()
  const logs: string[] = []
  return { runner, store, catalog: new EffortCatalog({ runner, store, log: m => { logs.push(m) } }), logs }
}

test('F040 T008：2.x 读出每个模型的档位（剔除 default）、ACP 删会话、清记录、不发对话、写一行日志', async () => {
  const { runner, store, catalog, logs } = setup(2)
  const result = await catalog.read(launchOf(2), MODELS)
  assert.deepEqual(result, { status: 'done', read: 2, failed: 0 })
  assert.deepEqual(store.efforts(2), { 'opencode-go/deepseek-v4.1-flash': { efforts: ['none', 'minimal', 'low', 'medium', 'high', 'max'] }, 'opencode-go/glm-5.3': { efforts: [] } })
  const proc = runner.spawns[0]!.proc
  assert.equal(proc.requests('session/delete').length, 1)
  assert.equal(proc.requests('session/prompt').length, 0, '探测进程从不发对话')
  assert.deepEqual(store.probeSessions(), [], '删掉即删记录')
  assert.deepEqual(runner.spawns[0]!.env, { ISOLATED: '1' }, '与成员同一套隔离环境')
  assert.match(logs.join('\n'), /\[opencode\] 深度目录（2\.x）：读取 2 个模型，成功 2，失败 0，探测会话已删除/u)
})

test('F040 T008：1.x（ACP 无 session/delete）→ 用 `opencode session delete <id> --pure`，同 env / cwd', async () => {
  const { runner, store, catalog } = setup(1)
  await catalog.read(launchOf(1), MODELS)
  const deletes = runner.runs.filter(r => r.argv[1] === 'session')
  assert.deepEqual(deletes.map(r => r.argv.slice(1)), [['session', 'delete', SESSION_ID, '--pure']])
  assert.equal(deletes[0]!.cwd, '/tmp/orkest-opencode-probe-test')
  assert.deepEqual(deletes[0]!.env, { ISOLATED: '1' })
  assert.deepEqual(store.probeSessions(), [])
  assert.deepEqual(sessionDeleteArgs(2, 'x'), ['session', 'delete', 'x', '--standalone'])
})

test('F040 T008 / AC-008：整轮超时 → 保存已读、删会话，结论写明超时', async () => {
  const { runner, store } = setup(2, { delay: model => (model === 'opencode-go/glm-5.3' ? new Promise(r => { setTimeout(r, 80) }) : Promise.resolve()) })
  const catalog = new EffortCatalog({ runner, store, log: () => undefined, totalMs: 40 })
  const result = await catalog.read(launchOf(2), [...MODELS, 'opencode-go/third'])
  assert.equal(result.status, 'done')
  // F040-CODE-016：卡住的那个模型到点即止（原来只在两个模型之间判、要等它读完）
  assert.equal(result.read, 1)
  assert.equal(result.failed, 2)
  assert.match(result.reason ?? '', /整轮超过 40ms/u)
  assert.equal(runner.spawns[0]!.proc.requests('session/delete').length, 1, '超时路径也删会话')
  assert.deepEqual(store.probeSessions(), [])
})

test('F040 T008：读到一半进程退出 → 走 CLI 删除；CLI 也删不掉 → 保留记录（attempts）并告警，下次启动补删', async () => {
  const { runner, store, logs } = setup(2)
  runner.onSpawn = proc => {
    effortAgent(proc, 2)
    proc.handlers.set('session/set_config_option', () => { proc.die(1); return new Promise(() => undefined) })
  }
  runner.sessionDelete = () => ({ code: 1, lines: [], stderr: 'database is locked', timedOut: false, truncated: false })
  const catalog = new EffortCatalog({ runner, store, log: m => { logs.push(m) } })
  const result = await catalog.read(launchOf(2), MODELS)
  assert.equal(result.status, 'failed')
  assert.deepEqual(runner.runs.filter(r => r.argv[1] === 'session').map(r => r.argv.slice(1)), [['session', 'delete', SESSION_ID, '--standalone']])
  assert.deepEqual(store.probeSessions().map(([id, r]) => [id, r.attempts]), [[SESSION_ID, 1]])
  assert.match(logs.join('\n'), /删除失败（第 1 次，记录保留到下次启动再删）.*database is locked/u)
  assert.match(logs.join('\n'), /探测会话待删/u)

  runner.sessionDelete = () => ({ code: 0, lines: [], stderr: '', timedOut: false, truncated: false })
  await catalog.cleanup(await launchOf(2)())
  assert.deepEqual(store.probeSessions(), [], '补删成功即清记录')
})

test('F040 T008：单飞——并发两次读取只拉起一个进程、拿同一个结果', async () => {
  const { runner, catalog } = setup(2)
  const [a, b] = await Promise.all([catalog.read(launchOf(2), MODELS), catalog.read(launchOf(2), MODELS)])
  assert.equal(runner.spawns.length, 1)
  assert.equal(a, b)
})

test('F040 T008：握手版本与拉起所按主版本不符 → failed，不建会话', async () => {
  const { runner, catalog } = setup(1)
  const result = await catalog.read(launchOf(2), MODELS)
  assert.equal(result.status, 'failed')
  assert.match(result.reason ?? '', /版本已变化/u)
  assert.equal(runner.spawns[0]!.proc.requests('session/new').length, 0)
})

test('F040 T008：只读客户端类型上没有对话 / 扩展方法（结构断言）', () => {
  const source = readFileSync(new URL('../../executor-acp/src/read-only-client.ts', import.meta.url), 'utf8')
  const iface = /export interface AcpReadOnlyClient \{([\s\S]*?)\n\}/u.exec(source)?.[1] ?? ''
  const methods = [...iface.matchAll(/^ {2}(\w+)\(/gmu)].map(m => m[1])
  assert.deepEqual(methods, ['initialize', 'newSession', 'setConfigOption', 'deleteSession', 'closeSession', 'close'], 'F041 只补 closeSession（session/close）一个会话方法')
  assert.doesNotMatch(source, /conn\.prompt|\.prompt\(|extMethod\(\s*['"]/u)
  assert.doesNotMatch(readFileSync(new URL('../src/effort/catalog.ts', import.meta.url), 'utf8'), /session\/prompt|\.prompt\(/u)
})

test('F040-CODE-007：切模型后回执的当前模型不是它（OpenCode 静默没切）/ 回执没有 configOptions → 该模型按失败计、不写，原缓存保留', async () => {
  const { runner, store } = setup(2)
  await store.put(2, 'opencode-go/glm-5.3', ['low', 'high'], 'probe')
  runner.onSpawn = proc => {
    effortAgent(proc, 2)
    proc.handlers.set('session/set_config_option', (message: { params?: unknown }) => {
      const value = (message.params as { value: string }).value
      if (value === 'opencode-go/glm-5.3') return { configOptions: optionsFor('opencode-go/deepseek-v4.1-flash') } // 没切过去，仍停在上一个模型
      return { configOptions: 'garbage' }
    })
  }
  const catalog = new EffortCatalog({ runner, store, log: () => undefined })
  const result = await catalog.read(launchOf(2), MODELS)
  assert.equal(result.status, 'failed')
  assert.equal(result.failed, 2)
  assert.match(result.reason ?? '', /没有切到该模型|回执没有 configOptions/u)
  assert.deepEqual(store.efforts(2)['opencode-go/glm-5.3'], { efforts: ['low', 'high'] }, '原缓存保留，没被上一个模型的档位或 [] 覆盖')
  assert.equal(store.efforts(2)['opencode-go/deepseek-v4.1-flash'], undefined, '回执畸形的不写')
})

test('F040-CODE-007：切换已确认、回执里没有 thought_level 项 → 记为无深度（OpenCode 对无深度模型不给该项）', async () => {
  const { store, catalog } = setup(2)
  await catalog.read(launchOf(2), ['opencode-go/glm-5.3'])
  assert.deepEqual(store.efforts(2)['opencode-go/glm-5.3'], { efforts: [] })
})

test('F040-CODE-009：session/new 一返回就写待删记录——set_config_option 还没应答（宿主此时崩溃）时记录已在', async () => {
  const { HANG, waitFor } = await import('../../executor-acp/tests/support/fake-agent.ts')
  const { runner, store } = setup(2)
  runner.onSpawn = proc => {
    effortAgent(proc, 2)
    proc.handlers.set('session/set_config_option', () => HANG)
  }
  const catalog = new EffortCatalog({ runner, store, log: () => undefined, totalMs: 200, stepMs: 100 })
  const reading = catalog.read(launchOf(2), MODELS)
  await waitFor(() => (runner.spawns[0]?.proc.requests('session/set_config_option').length ?? 0) > 0)
  assert.deepEqual(store.probeSessions().map(([id]) => id), [SESSION_ID], '删除之前记录已在')
  await reading
})

test('F040-CODE-013：启动补删——主版本不符的记录跳过；CLI 报会话不存在视为已删；连续失败到上限放弃并清记录（写明手动删除）', async () => {
  const { runner, store, logs } = setup(2)
  await store.rememberProbeSession('ses_v1', { major: 1, cwd: '/tmp/orkest-opencode-probe-test', attempts: 0 })
  await store.rememberProbeSession('ses_gone', { major: 2, cwd: '/tmp/orkest-opencode-probe-test', attempts: 0 })
  await store.rememberProbeSession('ses_stuck', { major: 2, cwd: '/tmp/orkest-opencode-probe-test', attempts: PROBE_DELETE_MAX_ATTEMPTS - 1 })
  runner.sessionDelete = call => call.argv.includes('ses_gone')
    ? { code: 1, lines: [], stderr: 'Error: Session not found: ses_gone', timedOut: false, truncated: false }
    : { code: 1, lines: [], stderr: 'database is locked', timedOut: false, truncated: false }
  const catalog = new EffortCatalog({ runner, store, log: m => { logs.push(m) } })
  await catalog.cleanup(await launchOf(2)())
  assert.deepEqual(runner.runs.filter(r => r.argv[1] === 'session').map(r => r.argv[3]).sort(), ['ses_gone', 'ses_stuck'], '1.x 的记录不按 2.x 删')
  assert.deepEqual(store.probeSessions().map(([id]) => id), ['ses_v1'], '不存在的视为已删；到上限的放弃并清记录')
  assert.match(logs.join('\n'), /ses_stuck.*已失败 \d+ 次，放弃自动删除/u)
})

test('F040-CODE-016：整轮上限按每一步的剩余时间判——单个模型卡住时到点就结束（不等单步上限），已删会话', async () => {
  const { runner, store } = setup(2, { delay: model => (model === 'opencode-go/glm-5.3' ? new Promise(r => { setTimeout(r, 2_000) }) : Promise.resolve()) })
  const catalog = new EffortCatalog({ runner, store, log: () => undefined, totalMs: 150, stepMs: 5_000 })
  const started = Date.now()
  const result = await catalog.read(launchOf(2), MODELS)
  assert.ok(Date.now() - started < 1_500, `到点即结束（实际 ${String(Date.now() - started)}ms）`)
  assert.equal(result.read, 1)
  assert.match(result.reason ?? '', /整轮超过 150ms/u)
})

test('F040-CODE-016：运行日志按值脱敏——1.x 拉起环境里的口令不出现在日志（含 CLI 删除失败时拼进去的 stderr）', async () => {
  const { runner, store, logs } = setup(1)
  runner.sessionDelete = () => ({ code: 1, lines: [], stderr: 'auth failed for opencode:SECRET-PW-123', timedOut: false, truncated: false })
  const catalog = new EffortCatalog({ runner, store, log: m => { logs.push(m) } })
  const launch = async () => ({ ...(await launchOf(1)()), env: { OPENCODE_SERVER_PASSWORD: 'SECRET-PW-123' } })
  await catalog.read(launch, MODELS)
  assert.ok(logs.length > 0)
  assert.equal(logs.some(m => m.includes('SECRET-PW-123')), false, logs.join('\n'))
  assert.ok(logs.some(m => m.includes('***')))
})

test('F040-CODE-017：单飞只合并覆盖本次请求的读取——别的模型正在读时，先等它结束、再为本次的模型单独读一轮（不误报成功）', async () => {
  const { runner, store } = setup(2, { delay: model => (model === 'opencode-go/deepseek-v4.1-flash' ? new Promise(r => { setTimeout(r, 50) }) : Promise.resolve()) })
  const catalog = new EffortCatalog({ runner, store, log: () => undefined })
  const other = catalog.read(launchOf(2), ['opencode-go/deepseek-v4.1-flash'])
  const mine = catalog.read(launchOf(2), ['opencode-go/glm-5.3'])
  const covered = catalog.read(launchOf(2), ['opencode-go/deepseek-v4.1-flash'])
  assert.equal(await covered, await other, '覆盖本次请求的读取照常合并')
  const result = await mine
  assert.equal(result.read, 1)
  assert.deepEqual(store.efforts(2)['opencode-go/glm-5.3'], { efforts: [] }, '本次请求的模型真的读到了')
  assert.equal(runner.spawns.length, 2, '另起了一轮')
})
