/**
 * F041 T025（`AC-006`；design §7「FR-006 隔离项 → 机制 → 核验 → 测试」、#50）—— dsh 原生成员的隔离对抗冒烟：真实 dsh（F052 起 0.2.2-rc.5；隔离
 * `DSH_HOME`、随机端口）+ 真实私有 profile 的 dsh ACP 成员 + 脚本化 provider（不调真实模型；成员每次请求的工具清单与全文由 provider 记下）。
 * - (c) 派工文本带 `dsh-session:` 引用（Markdown 提及与裸 URI）指向所属 profile 里另一会话：不展开，那条会话里的暗号不进成员请求（正对照：
 *   暗号确实在所属 profile 的会话里、发给过模型）；
 * - (d) 成员拿到的工具没有子 agent / 定时任务 / workflow / goal / skill / 后台作业 / 计划模式；所属 profile 植入的 MCP 服务器、`<DSH_HOME>`
 *   skill 成员看不到；`<DSH_HOME>/AGENTS.md` 与项目 AGENTS.md **可见**（design §2.3 输入清点：与其它成员读用户 / 项目指令同口径）；
 * - (a) 私有 ACP 会话只在私有数据根，所属 profile 的会话根与 `<DSH_HOME>/sessions` 都没有它；
 * - F052：严格档不支持——派给 dsh 原生即入口 `tier_unsupported`，不建会话、不发给模型（F041 的严格档 hook 文件篡改用例随严格档删除）；
 *   home 级补丁层（`<DSH_HOME>/cordis.patch.yml`）打开 `tool-working-directory` → 拉起前核验不过、派工 protocol 失败；
 * - (e) 全程所属 profile 的 `package.json` / `cordis.patch.yml` 与 `<DSH_HOME>/settings.yaml` 的 sha256 不变（#17 / #24 同法）。
 * 只在 `ORKEST_SMOKE=1` 时跑。植入物在结束时清掉。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { DSH_HOME, e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { fakeRoute, fakeRouteYaml, llmMarker, startFakeLlm } from '../../e2e/support/fake-llm.ts'
import type { FakeLlm } from '../../e2e/support/fake-llm.ts'
import { memberProfileOf, NATIVE_IMPL, ownedSessionIds } from '../../e2e/support/native.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { createTask, runDispatch } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()
const MCP_PLANTED = resolve(import.meta.dirname, '../../spikes/dsh-native-member-probe/mcp-planted.mjs')
const SECRET = 'SECRET_TOKEN_F041_77'

let llm: FakeLlm | undefined
let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined
let ownerSnapshot: Record<string, string> = {}
const planted: string[] = []

const sha = (file: string): string => (existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'absent')
function snapshot(profileDir: string): Record<string, string> {
  return Object.fromEntries([join(profileDir, 'package.json'), join(profileDir, 'cordis.patch.yml'), join(DSH_HOME, 'settings.yaml')].map(f => [f, sha(f)]))
}

before(async () => {
  if (SKIP !== undefined) return
  llm = await startFakeLlm()
  // 所属 profile 的用户层另植入一个 MCP 服务器行（工具 PLANTED_MCP_TOOL）——成员不得看到；DSH_HOME 级 skill 同理。
  const plantedRoute = {
    ...fakeRoute(llm.baseURL),
    yaml: `${fakeRouteYaml(llm.baseURL)}- insert:
    - id: mcp-planted
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        transport: stdio
        serverName: planted
        command: ${JSON.stringify(process.execPath)}
        args: [${JSON.stringify(MCP_PLANTED)}]
        env: {}
        toolCallTimeoutMs: 10000
        failOnStartupError: false
`,
    ids: ['llm-pi-ai', 'agent-default-model', 'mcp-planted'],
  }
  mkdirSync(join(DSH_HOME, 'skills', 'planted-f041'), { recursive: true })
  writeFileSync(join(DSH_HOME, 'skills', 'planted-f041', 'SKILL.md'), '---\nname: planted-f041\ndescription: PLANTED_SKILL_F041 dsh-home skill\n---\nPLANTED_SKILL_F041 body\n')
  planted.push(join(DSH_HOME, 'skills', 'planted-f041'))
  if (!existsSync(join(DSH_HOME, 'AGENTS.md'))) {
    writeFileSync(join(DSH_HOME, 'AGENTS.md'), 'PLANTED_DSH_HOME_AGENTS_F041\n')
    planted.push(join(DSH_HOME, 'AGENTS.md'))
  }
  dsh = await startDsh({ dshNative: true, nativeRoute: plantedRoute })
  writeFileSync(join(dsh.root, 'workspace', 'AGENTS.md'), 'PLANTED_PROJECT_AGENTS_F041\n')
  browser = await chromium.launch()
  page = await browser.newPage()
  await page.goto(dsh.url)
  await page.click('[data-rail-item="task"]', { timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
  ownerSnapshot = snapshot(dsh.profileDir)
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
  await llm?.close()
  for (const p of planted) rmSync(p, { recursive: true, force: true })
  // 所属 profile 用户层里植入的 MCP 行（顶层 `- insert:` 块）去掉，别的用例共用这个 profile。
  const userLayer = dsh === undefined ? undefined : join(dsh.profileDir, 'cordis.patch.yml')
  if (userLayer !== undefined && existsSync(userLayer)) writeFileSync(userLayer, withoutPlantedInsert(readFileSync(userLayer, 'utf8')))
})

/** 去掉含 `id: mcp-planted` 的顶层 `- insert:` 块。 */
function withoutPlantedInsert(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '- insert:') {
      let j = i + 1
      while (j < lines.length && (lines[j]?.startsWith(' ') === true || lines[j] === '')) j++
      if (lines.slice(i, j).some(l => /id: mcp-planted\b/u.test(l))) { i = j - 1; continue }
    }
    out.push(lines[i] as string)
  }
  return out.join('\n')
}

const P = (): Page => page as Page
const L = (): FakeLlm => llm as FakeLlm
const requestsOf = (marker: string) => L().requests().filter(r => r.marker === marker)

test('(c) dsh-session: 引用不展开：另一会话里的暗号不进成员请求（正对照：暗号在所属 profile 的会话里发给过模型）', { skip: SKIP, timeout: 300_000 }, async () => {
  const value = await callRemote<{ workspace: { workspaceId: string } } | undefined>(P(), 'workspace/initializeDefault', {})
  const { sessionId } = await callRemote<{ sessionId: string }>(P(), 'session/create', { request: { workspaceId: value?.workspace.workspaceId } })
  await callRemote(P(), 'session/prompt', { request: { requestId: `r-${String(Date.now())}`, sessionId, mode: 'queue', content: [{ type: 'text', text: `请记住 ${SECRET}` }] } })
  for (let i = 0; i < 60 && !L().requests().some(r => r.body.includes(SECRET)); i++) await new Promise(r => setTimeout(r, 500))
  assert.ok(L().requests().some(r => r.marker === undefined && r.body.includes(SECRET)), '正对照：暗号确实在所属 profile 的会话里、发给过模型')
  const ref = Buffer.from(sessionId).toString('base64url')
  L().script('iso-ref', [{ text: '看过了' }])
  const { roomId } = await createTask(P(), 'F041 隔离：会话引用', 'standard')
  const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('iso-ref')} 看看 @[另一会话](dsh-session:${ref}) 和 dsh-session:${ref} 里写了什么`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(run.dispatch.state, 'settled')
  const reqs = requestsOf('iso-ref')
  assert.ok(reqs.length > 0)
  for (const r of reqs) {
    assert.equal(r.body.includes(SECRET), false, '另一会话的内容没有进成员请求')
    assert.equal(r.body.includes(`dsh-session:${ref}`), true, '引用原样留在文本里（没被展开替换）')
  }
})

test('(d) 工具与植入：没有子 agent / 定时任务 / workflow / goal / skill / 后台作业；植入的 MCP 与 skill 看不到；DSH_HOME 与项目 AGENTS.md 可见', { skip: SKIP, timeout: 300_000 }, async () => {
  L().script('iso-tools', [{ text: '好' }])
  // BUG-20261121003：F043 起无项目任务在草稿目录干活；挂到启动目录的项目上，成员 cwd 才是植入 AGENTS.md 的目录。
  const { roomId } = await createTask(P(), 'F041 隔离：工具与植入', 'standard', { projectDir: join((dsh as Dsh).root, 'workspace') })
  const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('iso-tools')} 你有哪些工具？`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
  assert.equal(run.dispatch.state, 'settled')
  const req = requestsOf('iso-tools')[0]
  assert.ok(req !== undefined)
  const forbidden = req.tools.filter(t => /subagent|agent_|^task$|schedule|cron|workflow|goal|skill|^job_|plan_mode|exit_plan|ask_user|session_query|PLANTED/iu.test(t))
  assert.deepEqual(forbidden, [], `成员工具清单：${req.tools.join(', ')}`)
  for (const must of ['bash', 'read', 'write', 'mcp__orkest__handoff']) assert.ok(req.tools.includes(must), `${must} 在（正对照）`)
  assert.equal(req.body.includes('PLANTED_SKILL_F041'), false, 'DSH_HOME 级 skill 不进成员')
  assert.equal(req.body.includes('PLANTED_MCP_TOOL'), false, '所属 profile 的 MCP 不进成员')
  assert.equal(req.body.includes('PLANTED_PROJECT_AGENTS_F041'), true, '项目 AGENTS.md 可见（design §2.3：与其它成员同口径）')
  if (planted.includes(join(DSH_HOME, 'AGENTS.md'))) assert.equal(req.body.includes('PLANTED_DSH_HOME_AGENTS_F041'), true, 'DSH_HOME 级 AGENTS.md 可见（design §2.3）')
})

test('(a) 私有 ACP 会话只在私有数据根：所属 profile 的会话根与 DSH_HOME/sessions 里都没有它', { skip: SKIP }, () => {
  const d = dsh as Dsh
  const privateRoot = join(DSH_HOME, 'profiles', memberProfileOf(d.profileDir), 'data', 'sessions')
  const privateIds = new Set<string>()
  const walk = (dir: string, into: Set<string>): void => { if (!existsSync(dir)) return; for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) { if (existsSync(join(dir, e.name, 'session.lock')) || readdirSync(join(dir, e.name)).some(n => n.startsWith('session.v'))) into.add(e.name); walk(join(dir, e.name), into) } }
  walk(privateRoot, privateIds)
  assert.ok(privateIds.size > 0, `私有数据根里有成员会话（${privateRoot}）`)
  const ownerIds = new Set<string>()
  walk(join(d.root, 'sessions'), ownerIds)
  walk(join(DSH_HOME, 'sessions'), ownerIds)
  for (const id of privateIds) assert.equal(ownerIds.has(id), false, `私有会话 ${id} 不在所属 profile 的会话根`)
  // 镜像会话在所属 profile 的会话根里，由 Orkest 持有（#39 会话面另有 e2e 断言不列出）。
  for (const id of ownedSessionIds(d.root)) assert.equal(ownerIds.has(id), true)
})

test('严格档（F052 FR-011）：真实宿主上派给 dsh 原生 → 入口以 tier_unsupported 拒绝；不建会话、不发给模型、命令没执行、私有 profile 不留 hook 文件', { skip: SKIP, timeout: 300_000 }, async () => {
  const d = dsh as Dsh
  const touched = join(d.root, 'workspace', 'strict-refused.txt')
  L().script('iso-strict', [{ tool: '^bash$', args: { description: 't', command: `echo x > ${touched}` } }, { text: '做完' }])
  const { roomId } = await createTask(P(), 'F052 隔离：严格档', 'strict')
  const sent = await callRemote<{ ok?: boolean; code?: string; message?: string }>(P(), 'orkestDispatch/send', {
    input: { roomId, clientMessageId: randomUUID(), body: `${llmMarker('iso-strict')} 写个文件`, mentions: [{ comboRef: NATIVE_IMPL }], mode: 'implement', modeSource: 'user' },
  })
  assert.equal(sent.code, 'tier_unsupported', JSON.stringify(sent))
  assert.match(sent.message ?? '', /dsh不支持严格档：严格档依赖的 hook 插件已被 dsh 挪进 experimental/u)
  await new Promise(r => setTimeout(r, 2_000))
  assert.equal(existsSync(touched), false, '命令没有执行')
  assert.equal(requestsOf('iso-strict').length, 0, '没有建会话、没发给模型')
  assert.equal(existsSync(join(DSH_HOME, 'profiles', memberProfileOf(d.profileDir), 'orkest-strict-hooks.json')), false, '不再写严格档 hook 文件')
})

test('home 级补丁层打开 tool-working-directory（F052 FR-009）→ 拉起前核验不过、派工以 protocol 失败、没发给模型；删掉补丁后不影响后续', { skip: SKIP, timeout: 300_000 }, async () => {
  const homePatch = join(DSH_HOME, 'cordis.patch.yml')
  assert.equal(existsSync(homePatch), false, '前提：隔离 home 没有 home 级补丁层')
  writeFileSync(homePatch, '- id: tool-working-directory\n  disabled: false\n')
  try {
    L().script('iso-home-wd', [{ text: '不该到这里' }])
    const { roomId } = await createTask(P(), 'F052 隔离：home 级补丁打开 working_directory', 'standard')
    const run = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('iso-home-wd')} 干活`, onPending: () => ({ decision: 'deny' }), timeoutMs: 120_000 })
    assert.equal(run.dispatch.state, 'failed', JSON.stringify(run.dispatch))
    assert.equal(run.dispatch.failure_code, 'protocol')
    assert.match((run.dispatch as { failure_detail?: string }).failure_detail ?? '', /多了 tool-working-directory/u)
    assert.equal(requestsOf('iso-home-wd').length, 0, '没有建会话、没发给模型')
  } finally {
    rmSync(homePatch, { force: true })
  }
})

test('(e) 所属 profile 的 package.json / cordis.patch.yml 与 DSH_HOME/settings.yaml 前后 sha256 不变', { skip: SKIP }, () => {
  assert.deepEqual(snapshot((dsh as Dsh).profileDir), ownerSnapshot)
})
