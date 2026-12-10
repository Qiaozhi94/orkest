/**
 * BUG-20261010003：zcode 进程退出时，失败原因带上 stderr 尾部与退出码。
 *
 * TMPDIR 过长时 zcode 在 TMPDIR 下建 Unix socket，路径超过 108 字节 → `listen EINVAL`、exit code 1；
 * 原因只写在 stderr（与 zcode 自己的日志），Orkest 以前只报「进程已退出」。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { STDERR_TAIL_LINES } from '../src/stderr.ts'
import { ZcodeConnection } from '../src/transport.ts'
import { FakeZcodeProcess, HANG, until } from './support/fake-zcode.ts'
import { harness, openReady } from './support/harness.ts'

const EINVAL = 'Error: listen EINVAL: invalid argument /tmp/very/long/tmpdir/znr-11cb3e57-addc-479e-899b-e5699352ee70.sock'

test('启动期间退出：失败原因带退出码与 stderr 尾部，socket 路径过长时提示缩短 TMPDIR；之后续派的报错也带原因', async () => {
  const h = harness()
  h.runner.onSpawn = proc => {
    proc.handlers.set('session/create', (_m, fake) => {
      fake.pushStderr(EINVAL)
      queueMicrotask(() => { fake.kill(1) })
      return HANG
    })
  }
  const { session, seen } = await openReady(h, { prompt: 'x' })
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'exited'))
  const errors = seen.events.filter(e => e.kind === 'error')
  assert.equal(errors.length, 1, `只发一条 error：${JSON.stringify(errors)}`)
  const error = errors[0]
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'process_exit')
  assert.match(error.message, /启动期间退出/u)
  assert.match(error.message, /exit code 1/u)
  assert.match(error.message, /listen EINVAL/u)
  assert.match(error.message, /TMPDIR/u)
  await assert.rejects(session.continue('接着做'), (e: Error) => {
    assert.match(e.message, /无法续派/u)
    assert.match(e.message, /exit code 1/u)
    assert.match(e.message, /listen EINVAL/u)
    return true
  })
})

test('轮次进行中意外退出：原因附 stderr 尾部；没有 socket 错误时不给 TMPDIR 提示', async () => {
  const h = harness()
  const { proc, seen } = await openReady(h, { prompt: 'x' })
  proc.pushStderr('fatal: out of memory')
  await new Promise(resolve => setImmediate(resolve))
  proc.kill(1)
  await seen.waitFor(events => events.some(e => e.kind === 'status' && e.state === 'exited'))
  const error = seen.events.find(e => e.kind === 'error')
  assert.ok(error?.kind === 'error')
  assert.equal(error.code, 'process_exit')
  assert.match(error.message, /意外退出（exit code 1/u)
  assert.match(error.message, /fatal: out of memory/u)
  assert.doesNotMatch(error.message, /TMPDIR/u)
})

test('stderr 被持续消费且只留有界尾部（不读则 runner 的行队列无界增长）', async () => {
  const proc = new FakeZcodeProcess()
  const connection = new ZcodeConnection(proc)
  for (let i = 0; i < 100; i += 1) proc.pushStderr(`line ${String(i)}`)
  await until(() => connection.stderr.lines.at(-1) === 'line 99')
  assert.equal(connection.stderr.lines.length, STDERR_TAIL_LINES)
  proc.kill(0)
})
