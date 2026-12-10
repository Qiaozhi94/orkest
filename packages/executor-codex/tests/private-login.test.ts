/** F054 T006 / AC-001: both login entries use the checked host launch. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { test } from 'node:test'

import { FakeRunner } from './support.ts'

const home = '/private/codex/work'
const spec = { argv: ['/bin/codex', 'app-server'], cwd: '/private', env: { CODEX_HOME: home } }
const executorId = 'codex-work'

async function implementation() {
  const module = await import('../src/private-login.ts').catch(() => undefined)
  assert.ok(module?.CodexPrivateLogin, '缺少 CodexPrivateLogin 宿主登录入口')
  return module.CodexPrivateLogin
}

test('F054: device login on an unauthenticated account completes only for the matching login id and requester', async t => {
  const Login = await implementation()
  const runner = new FakeRunner(undefined, server => {
    server.handlers.set('initialize', () => ({ codexHome: home }))
    server.handlers.set('account/login/start', () => ({ type: 'chatgptDeviceCode', loginId: 'expected', verificationUrl: 'https://auth.openai.com/codex/device', userCode: '1234-ABCD' }))
  })
  const changes: string[] = []
  const login = new Login({ executorId, runner, prepare: async () => ({ home, spec }), checkHost: async () => undefined, current: () => true, changed: () => { changes.push(executorId) } })
  t.after(() => login.close())
  const challenge = await login.handle({ kind: 'begin', executorId }, 'peer-a')
  assert.equal(challenge.kind, 'challenge')
  if (challenge.kind !== 'challenge') return
  assert.equal(challenge.userCode, '1234-ABCD')
  const check = { kind: 'status' as const, executorId, attemptId: challenge.attemptId }
  assert.equal((await login.handle(check, 'peer-b')).kind, 'failed')
  runner.last.notify('account/login/completed', { loginId: 'wrong', success: true })
  assert.equal((await login.handle(check, 'peer-a')).kind, 'pending')
  runner.last.notify('account/login/completed', { loginId: 'expected', success: true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal((await login.handle(check, 'peer-a')).kind, 'complete')
  assert.ok(changes.every(id => id === executorId))
  assert.ok(runner.last.terminated)
})

test('F054: terminal tickets recheck the launch and reject expiry, replay and old registrations', async t => {
  const Login = await implementation()
  const runner = new FakeRunner()
  let failure: string | undefined
  let current = true
  let preparations = 0
  const login = new Login({ executorId, runner, prepare: async () => {
    preparations++
    if (failure !== undefined) throw new Error(failure)
    return { home, spec }
  }, checkHost: async () => undefined, current: () => current, changed: () => undefined })
  t.after(() => login.close())
  async function issue() {
    const result = await login.handle({ kind: 'terminal', executorId }, 'peer-a')
    assert.equal(result.kind, 'terminal')
    const match = /--endpoint '([^']+)' --ticket '([a-f0-9]+)'$/u.exec(result.command)
    assert.ok(match)
    const [_, path, ticket] = match
    const redeem = () => new Promise<{ kind: string; reason: string }>((resolve, reject) => {
      const socket = createConnection(path!)
      socket.on('error', reject)
      socket.on('connect', () => { socket.write(`${JSON.stringify({ ticket })}\n`) })
      let text = ''
      socket.on('data', chunk => { text += chunk })
      socket.on('end', () => { resolve(JSON.parse(text)) })
    })
    return { redeem, expiresAt: result.expiresAt }
  }
  const invalidDir = await issue()
  assert.equal(preparations, 0)
  failure = '目录失效'
  assert.match((await invalidDir.redeem()).reason, /目录失效/u)
  assert.match((await invalidDir.redeem()).reason, /票据/u)
  const missingCli = await issue()
  failure = 'Codex CLI 已移除'
  assert.match((await missingCli.redeem()).reason, /CLI 已移除/u)
  const expired = await issue()
  const clock = t.mock.method(Date, 'now', () => expired.expiresAt)
  assert.match((await expired.redeem()).reason, /超时/u)
  clock.mock.restore()
  const removed = await issue()
  current = false
  assert.match((await removed.redeem()).reason, /票据无效/u)
  assert.equal((await login.handle({ kind: 'begin', executorId }, 'peer-a')).kind, 'failed')
  assert.equal(preparations, 2)
  assert.equal(runner.spawnSpecs.length, 0)
})

test('F054: the host-generated terminal command displays the device code and completes', { timeout: 5_000 }, async t => {
  const Login = await implementation()
  const runner = new FakeRunner(undefined, server => {
    server.handlers.set('initialize', () => ({ codexHome: home }))
    server.handlers.set('account/login/start', () => ({ type: 'chatgptDeviceCode', loginId: 'terminal', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-5678' }))
  })
  const login = new Login({ executorId, runner, prepare: async () => ({ home, spec }), checkHost: async () => undefined, current: () => true, changed: () => undefined })
  t.after(() => login.close())
  const reply = await login.handle({ kind: 'terminal', executorId }, 'peer-a')
  assert.equal(reply.kind, 'terminal')
  const command = execFile('/bin/sh', ['-c', reply.command])
  t.after(() => { command.kill() })
  const stopped = once(command, 'close')
  let visible = ''
  assert.ok(command.stdout)
  command.stdout.on('data', chunk => {
    visible += String(chunk)
    if (visible.includes('ABCD-5678')) runner.last.notify('account/login/completed', { loginId: 'terminal', success: true })
  })
  assert.deepEqual(await stopped, [0, null])
  assert.match(visible, /ABCD-5678/u)
  assert.match(visible, /Codex 已登录/u)
  assert.equal(runner.spawnSpecs.length, 1)
})
