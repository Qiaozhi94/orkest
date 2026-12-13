/** F054 T004 / AC-002: a private Codex launch cannot fall back to the default account. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import * as account from '../src/account.ts'
import * as adapter from '../src/index.ts'
import { preparePrivateLaunch } from '../src/private-account.ts'
import { FakeRunner, offlineDetection, onlineDetection } from './support.ts'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'f054-private-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profileDir = join(root, 'profile')
  await mkdir(profileDir)
  const normal = join(root, 'default')
  await mkdir(normal)
  const runner = new FakeRunner(onlineDetection({ version: '0.174.0' }), server => {
    server.handlers.set('initialize', () => ({ codexHome: server.spec.env?.CODEX_HOME }))
    server.handlers.set('account/read', () => ({ account: { type: 'chatgpt', planType: 'plus' } }))
  })
  const home = join(profileDir, 'orkest', 'codex-accounts', 'work')
  const host = async () => ({ home: root, codexHome: normal })
  const build = (readHost = host) => adapter.createCodexAdapter({
    runner, executorId: 'codex-work', privateAccount: { accountId: 'work', profileDir, readHost },
  })
  runner.run = async () => ({ code: 0, lines: [JSON.stringify({ appServerVersion: '0.174.0', configRequirements: { requirements: {} } })], stderr: '', timedOut: false, truncated: false })
  return { build, home, normal, profileDir, root, runner }
}

test('F054: strict private auth accepts managed ChatGPT and rejects API keys, external and unknown types', () => {
  assert.equal(typeof account.privateAuthStateOf, 'function')
  assert.equal(account.privateAuthStateOf({ account: { type: 'chatgpt' } }).state, 'ready')
  for (const item of [null, {}, { type: 'apiKey' }, { type: 'chatgptAuthTokens' }, { type: 'unknown' }]) {
    assert.notEqual(account.privateAuthStateOf({ account: item }).state, 'ready')
  }
})

test('F054: ordinary launch forces the isolated home and removes caller authentication overrides', async t => {
  const { build, home, normal, root, runner } = await fixture(t)
  const codex = build()
  const session = await codex.open({ executionId: 'test', prompt: 'hello', workspace: root, env: { CODEX_HOME: normal, CODEX_SQLITE_HOME: normal, OPENAI_API_KEY: 'fake', CODEX_ACCESS_TOKEN: 'fake', UNRELATED: 'ok' } })
  try {
    assert.equal(runner.last.spec.env?.CODEX_HOME, home)
    assert.equal(runner.last.spec.env?.CODEX_SQLITE_HOME, home)
    assert.equal(runner.last.spec.env?.OPENAI_API_KEY, undefined)
    assert.equal(runner.last.spec.env?.CODEX_ACCESS_TOKEN, undefined)
    assert.ok(runner.last.spec.unsetEnv?.includes('CODEX_ACCESS_TOKEN'))
    assert.equal(runner.last.spec.env?.UNRELATED, 'ok')
    assert.ok(runner.last.frames.findIndex(f => f.method === 'account/read') < runner.last.frames.findIndex(f => f.method === 'thread/start'))
  } finally {
    await session.dispose()
  }
})

test('BUG-20261211001: private Codex writes pass the next launch check under a group-writable host umask', async t => {
  const { home, normal, profileDir, root, runner } = await fixture(t)
  const cliPath = join(root, 'test codex')
  await writeFile(cliPath, [
    '#!/bin/sh',
    'set -eu',
    'mkdir "$CODEX_HOME/log" "$CODEX_HOME/sessions"',
    ': > "$CODEX_HOME/log/.sqlite-maintenance.lock"',
    ': > "$CODEX_HOME/sessions/rollout.jsonl"',
    '',
  ].join('\n'), { mode: 0o700 })
  const launch = () => preparePrivateLaunch({
    account: { accountId: 'work', profileDir, readHost: async () => ({ home: root, codexHome: normal }) },
    runner, cliPath, version: '0.174.0', cwd: root,
  })

  for (const [mask, dirMode, fileMode] of [['0002', 0o755, 0o644], ['0077', 0o700, 0o600]] as const) {
    const { spec } = await launch()
    execFileSync('/bin/sh', ['-c', 'umask "$1" && shift && exec "$@"', 'test', mask, ...spec.argv], {
      cwd: spec.cwd, env: { ...process.env, ...spec.env },
    })
    await launch()
    assert.equal((await stat(join(home, 'sessions'))).mode & 0o777, dirMode)
    assert.equal((await stat(join(home, 'log', '.sqlite-maintenance.lock'))).mode & 0o777, fileMode)
    await rm(join(home, 'log'), { recursive: true })
    await rm(join(home, 'sessions'), { recursive: true })
  }
})

test('F054: a missing CLI rejects cold resume and sealed open with the account error', async t => {
  const { build, root, runner } = await fixture(t)
  runner.detection = offlineDetection()
  const codex = build()
  const rejected = { code: 'not_ready', details: { kind: 'codex_account_unavailable', executorId: 'codex-work', reason: runner.detection.reason } }
  await assert.rejects(codex.open({ executionId: 'old', prompt: '', resumeSessionId: 'old-thread', workspace: root }), rejected)
  await assert.rejects(codex.openSealed({ workspace: root, prompt: 'sealed', hostTools: [], onHostToolCall: async () => { throw new Error('unexpected call') } }), rejected)
  assert.equal(runner.spawnSpecs.length, 0)
})

test('F054: path escapes, configured state overlap and hard-linked auth are rejected before starting app-server', async t => {
  const { build, home, normal, profileDir, root, runner } = await fixture(t)
  const codex = build()
  await mkdir(home, { recursive: true, mode: 0o700 })
  for (const path of [join(profileDir, 'orkest', 'codex-accounts'), home]) await (await import('node:fs/promises')).chmod(path, 0o700)
  const rejects = async () => assert.rejects(codex.open({ executionId: 'test', prompt: 'hello', workspace: root }), { code: 'not_ready' })
  await symlink(normal, join(home, 'sessions'))
  await rejects()
  await rm(join(home, 'sessions'))
  await writeFile(join(normal, 'config.toml'), `sqlite_home = ${JSON.stringify(home)}\n`)
  await rejects()
  await rm(join(normal, 'config.toml'))
  const nested = join(normal, 'sessions', '2026', '12')
  await mkdir(nested, { recursive: true })
  await symlink(home, join(nested, 'shared-rollout'))
  await rejects()
  await rm(join(nested, 'shared-rollout'))
  await writeFile(join(home, 'config.toml'), 'chatgpt_base_url = "https://example.invalid/"\n')
  await rejects()
  await rm(join(home, 'config.toml'))
  const auth = join(normal, 'auth.json')
  await writeFile(auth, '{}')
  await (await import('node:fs/promises')).link(auth, join(home, 'auth.json'))
  await rejects()
  assert.equal(runner.spawnSpecs.length, 0)
})

test('F054-CODE-002: redirected default storage trees allow clean targets and reject indirect cross-account links, cycles and unverifiable entries', async t => {
  const { build, home, normal, root, runner } = await fixture(t)
  const codex = build()
  const externalSessions = join(root, 'external-sessions')
  const nested = join(externalSessions, '2026', '12')
  const sharedClean = join(root, 'shared-clean')
  await mkdir(nested, { recursive: true })
  await mkdir(sharedClean, { recursive: true })
  await writeFile(join(nested, 'rollout.jsonl'), '{}\n')
  await symlink(sharedClean, join(nested, 'dag-a'))
  await symlink(sharedClean, join(nested, 'dag-b'))
  await symlink(externalSessions, join(normal, 'sessions'))

  const clean = await codex.open({ executionId: 'clean', prompt: 'hello', workspace: root })
  await clean.dispose()
  const spawnsAfterClean = runner.spawnSpecs.length

  const rejects = async () => assert.rejects(codex.open({ executionId: 'bad', prompt: 'hello', workspace: root }), { code: 'not_ready' })

  await symlink(home, join(nested, 'indirect-escape'))
  await rejects()
  await rm(join(nested, 'indirect-escape'))

  const secondHop = join(root, 'second-hop')
  await mkdir(secondHop, { recursive: true })
  await writeFile(join(home, 'auth.json'), '{}', { mode: 0o600 })
  await symlink(secondHop, join(nested, 'hop'))
  await symlink(join(home, 'auth.json'), join(secondHop, 'leaked-auth.json'))
  await rejects()
  await rm(join(secondHop, 'leaked-auth.json'))
  await rm(join(nested, 'hop'))
  await rm(join(home, 'auth.json'))

  await symlink(externalSessions, join(nested, 'self-cycle'))
  await rejects()
  await rm(join(nested, 'self-cycle'))

  await symlink(normal, join(nested, 'root-cycle'))
  await rejects()
  await rm(join(nested, 'root-cycle'))

  await symlink(join(home, 'missing-rollout.jsonl'), join(nested, 'dangling'))
  await rejects()
  await rm(join(nested, 'dangling'))

  if (process.getuid?.() !== 0) {
    const unreadable = join(nested, 'unreadable')
    await mkdir(unreadable, { mode: 0o000 })
    try {
      await rejects()
    } finally {
      await chmod(unreadable, 0o700)
      await rm(unreadable, { recursive: true, force: true })
    }
  }

  assert.equal(runner.spawnSpecs.length, spawnsAfterClean)
})
