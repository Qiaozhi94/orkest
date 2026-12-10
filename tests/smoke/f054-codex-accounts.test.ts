/** F054 T012 / AC-002, AC-003: real CLI isolation and opt-in two-account verification. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { codexPrivateHomeOf, type ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { createCodexAdapter } from '@qiaozhi/orkest-executor-codex'
import { makeRunner, SMOKE_DISABLED_REASON, SMOKE_ENABLED, turnFinished } from './f002-harness.ts'

const ID = 'gpt-5x'
const PRIVATE_ID = 'codex-gpt-5x'

test('F054 T012: an isolated, signed-out real Codex cannot start a thread', { skip: SMOKE_ENABLED ? false : SMOKE_DISABLED_REASON, timeout: 50_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'f054-real-'))
  const profile = join(root, 'profile')
  const normal = join(root, 'default')
  await mkdir(profile)
  await mkdir(normal)
  const old = { home: process.env.CODEX_HOME, sqlite: process.env.CODEX_SQLITE_HOME }
  process.env.CODEX_HOME = normal
  process.env.CODEX_SQLITE_HOME = normal
  const env = makeRunner('f054-real-signed-out')
  const adapter = createCodexAdapter({ runner: env.runner, executorId: PRIVATE_ID, privateAccount: { accountId: ID, profileDir: profile } })
  t.after(async () => {
    if (old.home === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = old.home
    if (old.sqlite === undefined) delete process.env.CODEX_SQLITE_HOME
    else process.env.CODEX_SQLITE_HOME = old.sqlite
    await adapter.disposeAll()
    await env.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const probe = await adapter.probe()
  if (probe.state !== 'online') { t.skip(probe.offlineReason ?? '缺少 Codex CLI'); return }
  const info = await adapter.runtimeInfo(probe)
  if (!info.cliVersion?.startsWith('0.174.') && info.reason?.includes('0.174.x') === true) {
    t.skip(info.reason)
    return
  }
  assert.deepEqual(info.auth, { mode: 'cli_login', state: 'signed_out' }, info.reason ?? info.rateLimitsNote)
  assert.equal(info.codexAccount?.state, 'unavailable')
  assert.ok((await stat(codexPrivateHomeOf(profile, ID))).isDirectory())
  await assert.rejects(adapter.open({ workspace: root, executionId: 'signed-out', prompt: '这条消息不得执行' }), { code: 'not_ready' })
})

const authorized = process.env.ORKEST_F054_REAL_DUAL === '1'
const defaultHome = process.env.ORKEST_F054_TEST_DEFAULT_HOME
const profileDir = process.env.ORKEST_F054_TEST_PROFILE_DIR
const authorizedSkip = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON
  : authorized && defaultHome && profileDir
    ? false
    : '需要两份独立授权的测试登录。指定 ORKEST_F054_TEST_DEFAULT_HOME 与 ORKEST_F054_TEST_PROFILE_DIR，设置 ORKEST_F054_REAL_DUAL=1，再运行本文件。'

test('F054 T012: two authorized test accounts overlap and cold-resume their own threads', { skip: authorizedSkip, timeout: 300_000 }, async t => {
  assert.ok(defaultHome && profileDir)
  const realDefault = resolve(defaultHome)
  const realProfile = resolve(profileDir)
  // The owner explicitly identifies both homes as dedicated smoke-test homes.
  await stat(join(realDefault, '.orkest-f054-test'))
  await stat(join(realProfile, '.orkest-f054-test'))
  const previous = { home: process.env.CODEX_HOME, sqlite: process.env.CODEX_SQLITE_HOME }
  process.env.CODEX_HOME = realDefault
  process.env.CODEX_SQLITE_HOME = realDefault
  const root = await mkdtemp(join(tmpdir(), 'f054-real-dual-'))
  const release = join(root, 'release')
  const firstHost = makeRunner('f054-real-authorized-first')
  const secondHost = makeRunner('f054-real-authorized-resume')
  t.after(async () => {
    if (previous.home === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous.home
    if (previous.sqlite === undefined) delete process.env.CODEX_SQLITE_HOME
    else process.env.CODEX_SQLITE_HOME = previous.sqlite
    await Promise.all([firstHost.dispose(), secondHost.dispose()])
    await rm(root, { recursive: true, force: true })
  })
  const adaptersOf = (host: typeof firstHost) => [
    createCodexAdapter({ runner: host.runner }),
    createCodexAdapter({ runner: host.runner, executorId: PRIVATE_ID, privateAccount: { accountId: ID, profileDir: realProfile } }),
  ]
  const prefixes = ['F054-ALPHA', 'F054-BETA']
  const first = adaptersOf(firstHost)
  const opened = await Promise.all(first.map((adapter, i) => adapter.open({
    workspace: root,
    executionId: 'authorized-' + String(i),
    prompt: 'Remember ' + prefixes[i] + '. Use the shell to wait while the file ' + release + ' does not exist. Once it exists respond with only the remembered code.',
  })))
  const buffers = opened.map(() => [] as ExecutorEvent[])
  const drains = opened.map(async (session, i) => {
    const events = buffers[i]!
    for await (const event of session.events) {
      events.push(event)
      if (turnFinished(events)) break
    }
  })
  try {
    const deadline = Date.now() + 80_000
    while (Date.now() < deadline && !buffers.every(events => events.some(event => event.kind === 'status' && event.state === 'running' || event.kind === 'tool_use'))) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(buffers.every(events => events.some(event => event.kind === 'status' && event.state === 'running' || event.kind === 'tool_use') && !turnFinished(events)), 'both real turns must overlap before release')
  } finally {
    await writeFile(release, '')
  }
  await Promise.all(drains)
  const bindings = opened.map(session => session.sessionRef)
  await Promise.all(first.map(adapter => adapter.disposeAll()))
  const resumed = await Promise.all(adaptersOf(secondHost).map((adapter, i) => adapter.open({
    workspace: root, executionId: 'resumed-' + String(i), resumeSessionId: bindings[i]!.sessionId,
    prompt: 'Reply with only the code you remembered in the previous round.',
  })))
  assert.deepEqual(resumed.map(session => session.sessionRef), bindings)
  await Promise.all(resumed.map(async (session, i) => {
    let answer = ''
    for await (const event of session.events) {
      if (event.kind === 'text') answer += event.delta
      if (turnFinished([event])) break
    }
    assert.match(answer, new RegExp(prefixes[i]!, 'u'))
    await session.dispose()
  }))
})
