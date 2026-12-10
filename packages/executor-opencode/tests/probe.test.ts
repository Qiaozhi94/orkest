/**
 * F007 T012 / T013 / FR-009 / FR-004 / AC-007 —— 探测与核验的位置与副作用：
 * 执行器级探测在 Orkest 自有临时目录（此时没有工作目录）、结束即删；每次执行的核验在成员工作目录、与成员进程同 env；
 * 登录态 / 模型 / 生效权限都只经 CLI 只读命令，不改写用户配置文件（哈希不变）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { OpencodeProfile } from '../src/index.ts'
import { APPROVALS_CACHE_MS, DETECTION_TTL_MS } from '../src/index.ts'
import { FakeRunner } from './support/fake-runner.ts'

test('执行器级探测：agent list 在 Orkest 临时目录里跑两次（先取名与 mode、再带注入），结束后目录删除', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orkest-probe-root-'))
  try {
    const runner = new FakeRunner()
    await new OpencodeProfile({ runner, tempRoot: root }).probe()
    const lists = runner.agentListRuns()
    assert.equal(lists.length, 2)
    assert.ok(lists.every(r => r.cwd.startsWith(join(root, 'orkest-opencode-probe-'))))
    assert.equal(lists[0]?.env?.['OPENCODE_CONFIG_CONTENT'], undefined)
    assert.ok((lists[1]?.env?.['OPENCODE_CONFIG_CONTENT'] ?? '').includes('continue_loop_on_deny'))
    assert.equal(existsSync(lists[0]!.cwd), false, '临时目录已删除')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('模型清单取 opencode models（T005：与 configOptions 一致）；登录态取 auth list；runtimeInfo 写明额度口径', async () => {
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo(await profile.probe())
  assert.deepEqual(info.availableModels, ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3'])
  assert.deepEqual(info.auth, { mode: 'api_key', state: 'signed_in' })
  assert.match(info.rateLimitsNote ?? '', /没有只读额度接口/u)
  assert.ok(runner.runs.every(r => ['auth', 'models', 'agent'].includes(r.argv[1] ?? '')), '只跑只读命令')
})

test('探测与核验不改写用户配置文件：工作目录里的 opencode.json 哈希不变', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'orkest-ws-'))
  try {
    const config = join(workspace, 'opencode.json')
    writeFileSync(config, JSON.stringify({ agent: { build: { permission: { bash: 'allow' } } } }))
    const before = createHash('sha256').update(readFileSync(config)).digest('hex')
    const runner = new FakeRunner()
    const profile = new OpencodeProfile({ runner })
    await profile.probe()
    const plan = await profile.prepareLaunch({ workspace })
    await plan.approvalGate
    assert.equal(createHash('sha256').update(readFileSync(config)).digest('hex'), before)
    assert.ok(runner.agentListRuns().slice(-2).every(r => r.cwd === workspace), '每次执行的核验在成员工作目录')
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('每次拉起都重新取 agent 名（不缓存）：两次 prepareLaunch 共跑四次 agent list', async () => {
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner })
  await (await profile.prepareLaunch({ workspace: '/w1' })).approvalGate
  await (await profile.prepareLaunch({ workspace: '/w2' })).approvalGate
  assert.deepEqual(runner.agentListRuns().map(r => r.cwd), ['/w1', '/w1', '/w2', '/w2'])
})

test('F007-CODE-016：拉起复用 60s 内的在线检测，不在首响关键路径上重跑版本与 auth list；过期或离线即重测', async () => {
  let now = 1_000_000
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner, now: () => now })
  const authRuns = (): number => runner.runs.filter(r => r.argv[1] === 'auth').length
  await profile.probe()
  assert.equal(runner.detectSpecs.length, 1)
  assert.equal(authRuns(), 1)
  await (await profile.prepareLaunch({ workspace: '/w1' })).approvalGate
  assert.equal(runner.detectSpecs.length, 1, 'TTL 内复用探测时的检测')
  assert.equal(authRuns(), 1)
  now += DETECTION_TTL_MS
  await (await profile.prepareLaunch({ workspace: '/w2' })).approvalGate
  assert.equal(runner.detectSpecs.length, 2, '过期即重测')
  assert.equal(authRuns(), 2)

  const offline = new FakeRunner()
  offline.detection = { executorId: 'opencode', state: 'offline', reason: 'missing_binary：未安装', observedAt: 1 }
  const fresh = new OpencodeProfile({ runner: offline, now: () => now })
  await fresh.probe()
  offline.detection = new FakeRunner().detection
  await (await fresh.prepareLaunch({ workspace: '/w3' })).approvalGate
  assert.equal(offline.detectSpecs.length, 2, '离线结论不复用：刚装好的 CLI 立即可拉起')
})

test('F007-CODE-016：执行器级审批探测按载体 + 版本 + 配置内容缓存 60s；探测失败不缓存', async () => {
  let now = 1_000_000
  const runner = new FakeRunner()
  const profile = new OpencodeProfile({ runner, now: () => now })
  await profile.probe()
  await profile.probe()
  assert.equal(runner.agentListRuns().length, 2, '第二次 probe 命中缓存')
  runner.detection = { ...runner.detection, version: '1.18.36' }
  await profile.probe()
  assert.equal(runner.agentListRuns().length, 4, '版本变了即重探')
  now += APPROVALS_CACHE_MS
  await profile.probe()
  assert.equal(runner.agentListRuns().length, 6, '过期即重探')

  const failing = new FakeRunner()
  failing.agentList = () => ({ code: 1, lines: [], stderr: 'boom', timedOut: false, truncated: false })
  const flaky = new OpencodeProfile({ runner: failing, now: () => now })
  assert.equal((await flaky.probe()).capabilities.approvals_active, false)
  await flaky.probe()
  assert.equal(failing.agentListRuns().length, 2, '失败的探测不缓存：每次都重试')
})
