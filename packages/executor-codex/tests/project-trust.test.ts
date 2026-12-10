/**
 * BUG-20261006003：Codex 成员不得往用户的 `~/.codex/config.toml` 追加信任记录。
 *
 * codex 0.160.0 在 `thread/start` 时，cwd 位于 git 仓库、仓库根与 cwd 都没有信任记录、有效权限能写 cwd（成员缺省
 * `workspace-write`）→ 把仓库根以 `trusted` 写盘。普通成员的 `thread/start` / `thread/resume` 带 `projects[cwd]` 的内存
 * 信任覆盖后不再写（真实 CLI 实测，见 Bug 记录）；用户对 cwd 或上级目录显式给过非 `trusted` 时以用户配置为准、不覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createCodexAdapter, needsTrustOverride, threadResumeParams, threadStartParams } from '../src/index.ts'
import { EventCollector, FakeRunner, asRecord, type FakeAppServer } from './support.ts'

const WS = '/tmp/orkest-ws'
const TRUSTED = { projects: { [WS]: { trust_level: 'trusted' } } }

function withUserProjects(projects: Record<string, unknown>) {
  return (server: FakeAppServer): void => { server.handlers.set('config/read', () => ({ config: { projects } })) }
}

test('参数构造：trustCwd 时 thread/start 与 thread/resume 都带 config.projects[cwd].trust_level = trusted；不带时没有 config', () => {
  assert.deepEqual(threadStartParams({ cwd: WS, sandbox: 'workspace-write', trustCwd: true }).config, TRUSTED)
  assert.deepEqual(threadResumeParams({ threadId: 'th', cwd: WS, sandbox: 'workspace-write', trustCwd: true }).config, TRUSTED)
  assert.equal('config' in threadStartParams({ cwd: WS }), false)
  assert.equal('config' in threadResumeParams({ threadId: 'th', cwd: WS }), false)
})

test('判定：没有记录 / 已信任 → 覆盖；cwd 或上级目录显式非 trusted → 以用户配置为准；只按路径段匹配', () => {
  assert.equal(needsTrustOverride(WS, undefined), true)
  assert.equal(needsTrustOverride(WS, {}), true)
  assert.equal(needsTrustOverride(WS, { [WS]: { trust_level: 'trusted' } }), true)
  assert.equal(needsTrustOverride(WS, { '/tmp': { trust_level: 'trusted' } }), true)
  assert.equal(needsTrustOverride(WS, { [WS]: { trust_level: 'untrusted' } }), false)
  assert.equal(needsTrustOverride(`${WS}/sub`, { [`${WS}/`]: { trust_level: 'untrusted' } }), false, '上级目录（含尾斜杠写法）')
  assert.equal(needsTrustOverride(`${WS}-other`, { [WS]: { trust_level: 'untrusted' } }), true, '前缀相同但不是上级目录')
  assert.equal(needsTrustOverride(WS, { '/': { trust_level: 'untrusted' } }), false)
})

test('起会话：先 config/read，用户没有记录 → thread/start 带信任覆盖', async () => {
  const runner = new FakeRunner(undefined, withUserProjects({ '/home/u/repo': { trust_level: 'trusted' } }))
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: 'p' })
  assert.deepEqual(runner.last.methods().filter(m => m === 'config/read' || m === 'thread/start'), ['config/read', 'thread/start'])
  assert.deepEqual(asRecord(runner.last.lastFrame('config/read')?.params), { cwd: WS })
  assert.deepEqual(asRecord(runner.last.lastFrame('thread/start')?.params).config, TRUSTED)
  await session.dispose()
})

test('续接：thread/resume 同样带信任覆盖（否则续接时按未信任运行，与首派不一致）', async () => {
  const runner = new FakeRunner(undefined, withUserProjects({}))
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: '', resumeSessionId: 'th-resume' })
  await new EventCollector(session).waitForState('ready')
  assert.deepEqual(asRecord(runner.last.lastFrame('thread/resume')?.params).config, TRUSTED)
  await session.dispose()
})

test('用户显式不信任该仓库 → 不覆盖，以用户配置为准', async () => {
  const runner = new FakeRunner(undefined, withUserProjects({ [WS]: { trust_level: 'untrusted' } }))
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: 'p' })
  assert.equal('config' in asRecord(runner.last.lastFrame('thread/start')?.params), false)
  await session.dispose()
})

test('config/read 读不出（报错）→ 照样覆盖：不改写用户配置文件是首要不变量', async () => {
  const runner = new FakeRunner()
  const session = await createCodexAdapter({ runner }).open({ executionId: 'e', workspace: WS, prompt: 'p' })
  assert.ok(runner.last.methods().includes('config/read'))
  assert.deepEqual(asRecord(runner.last.lastFrame('thread/start')?.params).config, TRUSTED)
  await session.dispose()
})
