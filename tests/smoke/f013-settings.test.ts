/**
 * F013 T105（`NFR-001`、`AC-012`；design §3「执行器路径」、§5「空闲回收」）—— 真实 CLI 冒烟：经设置改执行器路径与空闲回收后，
 * 派工、回收、续派照常，用户 CLI 配置文件 sha256 不变。
 *
 * - 执行器共享层（连同本机运行时）与 Claude 执行器以 bundle 层装入，设置写得进；
 * - 经 `settings.mutate` 把本机运行时的 `cliPaths.claude-code` 改成一个包装脚本（记下每次调用再转交真实 claude），并把空闲回收改成 1 分钟——
 *   不重启 dsh；之后的派工经包装脚本拉起（下一次拉起即生效）；
 * - 成员空闲一分钟多后被回收（运行时视图见「已回收」）；续派原地复活、记得上一轮（#19 / #45）；
 * - 前后对 `~/.claude/settings.json`、`~/.codex/config.toml` 做 sha256（#9 / #17 / #24：只改 Orkest 拉起哪个可执行文件，不改用户 CLI 配置）。
 *
 * 花少量 Claude 额度：只在 `ORKEST_SMOKE=1` 时跑；隔离 `DSH_HOME`、随机端口。
 * 执行：`npm run build:core-service && npm run build:client && DSH_HOME=$(mktemp -d) ORKEST_SMOKE=1 node --test tests/smoke/f013-settings.test.ts`
 */
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { comboOf, runDispatch } from './support/f018-smoke.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing())
const USER_CONFIGS = ['.claude/settings.json', '.codex/config.toml']
const root = realpathSync(mkdtempSync(join(tmpdir(), 'f013-smoke-')))
const wrapper = join(root, 'claude-wrapper.sh')
const wrapperLog = join(root, 'claude-wrapper.log')
const shaBefore = new Map<string, string>()
const sha = (rel: string): string => {
  const file = join(homedir(), rel)
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'absent'
}

let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

interface Rejected { readonly ok: false; readonly code: string; readonly message: string }
function must<T>(what: string, value: T | Rejected): T {
  if (typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false) throw new Error(`${what}：${(value as Rejected).code} ${(value as Rejected).message}`)
  return value as T
}

/** 经 dsh 设置写一个字段（与「执行器」页同一入口）；带当前修订号。 */
async function setField(pg: Page, ns: string, path: readonly string[], value: unknown): Promise<void> {
  const view = await callRemote<{ namespaces: { ns: string; revision: number }[] }>(pg, 'settings/describe', {})
  const revision = view.namespaces.find(n => n.ns === ns)?.revision
  assert.ok(revision !== undefined, `${ns} 不在服务：设置写不进`)
  await callRemote(pg, 'settings/mutate', { ns, ops: [{ op: 'set', path, value }], expectedRevision: revision })
}

const wrapperCalls = (): string[] => (existsSync(wrapperLog) ? readFileSync(wrapperLog, 'utf8').split('\n').filter(l => l.trim() !== '') : [])

before(async () => {
  if (SKIP !== undefined) return
  for (const rel of USER_CONFIGS) shaBefore.set(rel, sha(rel))
  const real = execFileSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim()
  writeFileSync(wrapper, `#!/bin/sh\necho "$*" >> ${JSON.stringify(wrapperLog)}\nexec ${JSON.stringify(real)} "$@"\n`)
  chmodSync(wrapper, 0o755)
  dsh = await startDsh({ executors: 'real', bundles: ['@qiaozhi/orkest-executor-claude-code'], coreConfigInUserLayer: true })
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url)
}, { timeout: 300_000 })

after(async () => {
  await browser?.close()
  await dsh?.stop()
  rmSync(root, { recursive: true, force: true })
}, { timeout: 120_000 })

test('经设置改 Claude 的 CLI 路径与空闲回收（不重启）：下一次拉起走新路径；空闲一分钟后回收；续派原地复活、记得上一轮', { skip: SKIP, timeout: 900_000 }, async (t: TestContext) => {
  const pg = page as Page
  const comboRef = await comboOf(pg, 'claude-code', ['haiku', 'sonnet'])
  if (comboRef === undefined) { t.skip('claude-code 没有可用组合（未安装 / 未登录）：跳过，不计为通过'); return }
  await setField(pg, 'orkest-runner-local', ['cliPaths', 'claude-code'], wrapper)
  await setField(pg, 'orkest-executor-shared', ['idleRecycleMinutes'], 1)

  const word = `orkest-f013-${randomBytes(4).toString('hex')}`
  const created = must('createTask', await callRemote<{ room: { room_id: string } } | Rejected>(pg, 'orkestTasks/createTask', { input: { goal: 'F013 设置冒烟', idempotencyKey: randomUUID() } }))
  const roomId = created.room.room_id
  const first = await runDispatch(pg, { roomId, comboRef, body: `记住这个词：${word}。只回答「记住了」，不要使用任何工具。`, onPending: () => ({ decision: 'allow' }), timeoutMs: 300_000 })
  assert.equal(first.dispatch.state, 'settled', `第一轮没有正常结束：${first.dispatch.failure_code ?? ''}`)
  assert.ok(wrapperCalls().some(l => !/^--version$/u.test(l.trim()) && l.includes('stream-json')), `成员经设置里的新路径拉起：${JSON.stringify(wrapperCalls())}`)

  // 空闲回收：阈值 1 分钟，每分钟扫描一次——两三分钟内运行时视图出现「已回收」。
  const deadline = Date.now() + 240_000
  let recycled = 0
  while (Date.now() < deadline) {
    const view = await callRemote<{ machine: { recycledCount: number } }>(pg, 'orkestProjection/runtimeView', { _input: {} })
    recycled = view.machine.recycledCount
    if (recycled > 0) break
    await new Promise(r => setTimeout(r, 5_000))
  }
  assert.ok(recycled > 0, '改成 1 分钟后，空闲成员被回收')

  const calls = wrapperCalls().length
  const second = await runDispatch(pg, { roomId, comboRef, body: '我刚才让你记住的词是什么？只回答那个词，不要使用任何工具。', onPending: () => ({ decision: 'allow' }), timeoutMs: 300_000 })
  assert.equal(second.dispatch.state, 'settled', `续派没有正常结束：${second.dispatch.failure_code ?? ''}`)
  assert.match(second.answer, new RegExp(word, 'u'), '续派原地复活、记得上一轮')
  assert.ok(wrapperCalls().length > calls, '续派复活同样经新路径拉起')
})

test('用户 CLI 配置 sha256 不变（#9 / #17 / #24）', { skip: SKIP }, () => {
  for (const rel of USER_CONFIGS) assert.equal(sha(rel), shaBefore.get(rel), rel)
})
