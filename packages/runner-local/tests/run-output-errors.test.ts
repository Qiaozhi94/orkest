/** F039 AC-001/002/003：契约驱动，禁止按 runner 内部实现选择错误时序。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { createLocalRunner } from '../src/index.ts'
import type { SubprocessRuntimeLike, SubprocessHandleLike } from '../src/types.ts'
import { OutputErrorSeam, deferred, tick, within } from './support/output-error-seam.ts'

const RUN = { argv: ['fixture', 'private-argv-marker'], cwd: process.cwd(), env: { PRIVATE_ENV: 'private-env-marker' }, timeoutMs: 1200 }
const READ_MESSAGE = 'pipe read failed'

function readError(error: unknown, stream: string, cause: unknown): boolean {
  assert.ok(error instanceof Error, '读取故障必须拒绝为 Error')
  assert.match(error.message, new RegExp(stream, 'u'))
  assert.equal(error.cause, cause, 'cause 保持原值及身份')
  assert.doesNotMatch(error.message, /private-argv-marker|private-env-marker|private-output-marker/u)
  return true
}

for (const [name, stream, text] of [
  ['stdout 完整合法 JSON 行', 'stdout', '{"ok":true,"private-output-marker":1}\n'],
  ['stdout 未换行残留', 'stdout', '{"unfinished":'],
  ['stderr 故障且 stdout 完整合法', 'stderr', '{"ok":true}\n'],
] as const) {
  test(`F039 RED：${name}之后 error 必须拒绝`, async () => {
    const seam = new OutputErrorSeam()
    const cause = new Error(READ_MESSAGE)
    seam.onStart = () => { seam.stdout.emit('data', Buffer.from(text)); seam[stream].emit('error', cause); seam.finish() }
    await assert.rejects(createLocalRunner(seam).run(RUN), error => readError(error, stream, cause))
    assert.ok(seam.terminateCalls > 0 && seam.waitCalls > 0, '拒绝前经 seam 完成回收尝试')
  })
}

for (const cause of ['non Error read fault', undefined, null, { tag: 'opaque-read-cause' }]) {
  test(`F039 RED：非 Error cause (${String(cause)}) 也必须保留`, async () => {
    const seam = new OutputErrorSeam()
    seam.onStart = () => { seam.stdout.emit('error', cause); seam.finish() }
    await assert.rejects(createLocalRunner(seam).run(RUN), error => readError(error, 'stdout', cause))
  })
}

test('F039 RED：fault 即启动回收；waitForExit 尝试收尾之前 run 不得结算', async () => {
  const seam = new OutputErrorSeam()
  const release = deferred<boolean>()
  seam.waitResult = () => release.promise
  const cause = new Error(READ_MESSAGE)
  seam.onStart = () => { seam.stdout.emit('error', cause) }
  let settled = false
  const result = createLocalRunner(seam).run({ ...RUN, timeoutMs: 1600 })
    .then(value => { settled = true; return { value } }, error => { settled = true; return { error } })
  try {
    await within(seam.terminated.promise, 400, 'fault 应先于运行超时启动回收')
    await tick()
    assert.ok(seam.waitCalls > 0)
    assert.equal(settled, false, '门闩未释放，尝试未结束，不能提前 reject')
    release.resolve(true)
    const outcome = await within(result, 800, '回收结束之后必须拒绝')
    assert.ok('error' in outcome, '读取失败不得返回正常结果')
    readError(outcome.error, 'stdout', cause)
  } finally {
    release.resolve(true)
    seam.finish()
    await result
  }
})

test('F039 RED：provider outcome 永久未决且 waitForExit 无法确认，不得等自然退出或宣称范围空', async () => {
  const seam = new OutputErrorSeam()
  seam.onTerminate = () => { seam.stderr.emit('end') }
  seam.waitResult = async () => false
  const cause = new Error(READ_MESSAGE)
  seam.onStart = () => { seam.stdout.emit('error', cause) }
  const runner = createLocalRunner(seam)
  const result = runner.run({ ...RUN, timeoutMs: 1500 }).then(value => ({ value }), error => ({ error }))
  try {
    const outcome = await within(result, 600, '未知 provider 仍须有界拒绝')
    assert.ok('error' in outcome, '未知 provider 不能伪造正常 code')
    readError(outcome.error, 'stdout', cause)
    assert.doesNotMatch(outcome.error.message, /range.*empty|范围.*已空|已确认.*回收/u)
    assert.ok(seam.terminateCalls > 0 && seam.waitCalls > 0)
  } finally { seam.finish(); await result; await runner.disposeAll() }
})

test('F039 RED：exit 后 drain 内晚到的 error 仍拒绝', async () => {
  const seam = new OutputErrorSeam()
  const cause = new Error(READ_MESSAGE)
  seam.onTerminate = () => undefined
  seam.onStart = () => {
    seam.outcome.resolve({ exitCode: 0, signal: null })
    setTimeout(() => { seam.stdout.emit('error', cause); seam.stderr.emit('end') }, 25)
  }
  await assert.rejects(createLocalRunner(seam).run(RUN), error => readError(error, 'stdout', cause))
})

/** 诊断属性未冻结为公开名字，只要求结构化记录保留两流 / 原因。 */
function diagnostics(error: object): unknown[] {
  return Object.values(Object.getOwnPropertyDescriptors(error)).flatMap(descriptor => Array.isArray(descriptor.value) ? descriptor.value : [])
}

test('F039 RED：双流故障保留两份诊断，cause 为首先观测的原始值', async () => {
  const seam = new OutputErrorSeam()
  const first = new Error('stdout read failed')
  const second = new Error('stderr read failed')
  seam.onStart = () => { seam.stdout.emit('error', first); seam.stderr.emit('error', second); seam.finish() }
  await assert.rejects(createLocalRunner(seam).run(RUN), error => {
    readError(error, 'stdout', first)
    assert.match((error as Error).message, /stderr/u)
    const records = diagnostics(error as Error) as { stream?: string; cause?: unknown }[]
    assert.ok(records.some(record => record.stream === 'stdout' && record.cause === first))
    assert.ok(records.some(record => record.stream === 'stderr' && record.cause === second))
    return true
  })
})

for (const freeze of ['extensible', 'frozen', 'nonextensible'] as const) {
  test(`F039：provider Error 原身份优先 (${freeze})，不因附诊断换成 TypeError`, async () => {
    const seam = new OutputErrorSeam()
    const provider = new Error('provider exit observation unavailable', { cause: 'original provider cause' })
    if (freeze === 'frozen') Object.freeze(provider)
    if (freeze === 'nonextensible') Object.preventExtensions(provider)
    const cause = new Error(READ_MESSAGE)
    seam.onStart = () => { seam.stdout.emit('error', cause); seam.stderr.emit('end'); seam.outcome.reject(provider) }
    await assert.rejects(createLocalRunner(seam).run(RUN), error => {
      assert.equal(error, provider, 'provider 错误原对象优先')
      assert.equal((error as Error).cause, 'original provider cause')
      if (freeze === 'extensible') {
        assert.ok((diagnostics(provider) as { stream?: string; cause?: unknown }[]).some(record => record.stream === 'stdout' && record.cause === cause))
      }
      return true
    })
  })
}

test('F039 RED：fault 先到，provider 在回收尝试中拒绝，仍以冻结原 Error 身份优先', async () => {
  const seam = new OutputErrorSeam()
  const provider = Object.freeze(new Error('late provider observation failed', { cause: { provider: 'opaque' } }))
  const release = deferred<boolean>()
  seam.onTerminate = () => { seam.stderr.emit('end') }
  seam.waitResult = () => release.promise
  seam.onStart = () => { seam.stdout.emit('error', new Error(READ_MESSAGE)) }
  const result = createLocalRunner(seam).run({ ...RUN, timeoutMs: 1600 }).then(value => ({ value }), error => ({ error }))
  try {
    await within(seam.terminated.promise, 400, '读取错误先触发回收')
    seam.outcome.reject(provider)
    await tick()
    release.resolve(false)
    const outcome = await within(result, 800, 'provider 拒绝观测后结算')
    assert.ok('error' in outcome)
    assert.equal(outcome.error, provider, '故障先到也不能覆盖后续已观测的 provider 原异常')
  } finally { seam.outcome.reject(provider); release.resolve(false); await result }
})

test('F039 GREEN：131 KiB 以上合法 JSON / 无尾 LF / 拆 UTF-8 均保真', async () => {
  const seam = new OutputErrorSeam()
  const text = JSON.stringify({ payload: 'x'.repeat(132 * 1024), unicode: '中🙂' })
  const bytes = Buffer.from(text)
  const split = bytes.indexOf(Buffer.from('中')) + 2
  seam.onStart = () => {
    seam.stdout.emit('data', bytes.subarray(0, split))
    setImmediate(() => { seam.stdout.emit('data', bytes.subarray(split)); seam.finish() })
  }
  const result = await createLocalRunner(seam).run(RUN)
  assert.deepEqual(result, { code: 0, lines: [text], stderr: '', timedOut: false, truncated: false })
  assert.deepEqual(JSON.parse(result.lines[0]!), JSON.parse(text))
})

test('F039 GREEN：exit 后 drain 内正常尾输出仍完整', async () => {
  const seam = new OutputErrorSeam()
  seam.onTerminate = () => undefined
  seam.onStart = () => {
    seam.stdout.emit('data', Buffer.from('head\n'))
    seam.outcome.resolve({ exitCode: 0, signal: null })
    setTimeout(() => { seam.stdout.emit('data', Buffer.from('tail')); seam.stdout.emit('end'); seam.stderr.emit('end') }, 25)
  }
  assert.deepEqual(await createLocalRunner(seam).run(RUN), { code: 0, lines: ['head', 'tail'], stderr: '', timedOut: false, truncated: false })
})

test('F039 GREEN：普通非零 / maxLines / timeout 保持返回值语义', async () => {
  const failed = new OutputErrorSeam()
  failed.onStart = () => { failed.stdout.emit('data', 'normal\n'); failed.stderr.emit('data', 'warning\n'); failed.finish(7) }
  assert.deepEqual(await createLocalRunner(failed).run(RUN), { code: 7, lines: ['normal'], stderr: 'warning\n', timedOut: false, truncated: false })
  const capped = new OutputErrorSeam()
  capped.onStart = () => { capped.stdout.emit('data', 'one\ntwo\nthree\n'); capped.finish() }
  assert.deepEqual(await createLocalRunner(capped).run({ ...RUN, maxLines: 2 }), { code: 0, lines: ['one', 'two'], stderr: '', timedOut: false, truncated: true })
  const silent = new OutputErrorSeam()
  const timedOut = await createLocalRunner(silent).run({ ...RUN, timeoutMs: 30 })
  assert.equal(timedOut.timedOut, true)
  assert.equal(timedOut.truncated, false)
  assert.deepEqual(timedOut.lines, [])
  assert.ok(silent.terminateCalls > 0)
})

test('F039 GREEN：普通 EOF / close 的坏 JSON 仍作为文本返回，不伪造读取异常', async () => {
  const seam = new OutputErrorSeam()
  seam.onStart = () => { seam.stdout.emit('data', '{"unfinished":'); seam.stdout.emit('close'); seam.stderr.emit('close'); seam.outcome.resolve({ exitCode: 0, signal: null }) }
  assert.deepEqual(await createLocalRunner(seam).run(RUN), { code: 0, lines: ['{"unfinished":'], stderr: '', timedOut: false, truncated: false })
})

test('F039 GREEN：drain 预算之后的晚到 error 不延长预算，也无 unhandled rejection', async () => {
  const seam = new OutputErrorSeam()
  seam.onTerminate = () => undefined
  seam.onStart = () => { seam.stderr.emit('end'); seam.outcome.resolve({ exitCode: 0, signal: null }) }
  const unhandled: unknown[] = []
  const listener = (error: unknown): void => { unhandled.push(error) }
  process.on('unhandledRejection', listener)
  try {
    const result = await within(createLocalRunner(seam).run(RUN), 8000, 'drain 必须有界')
    assert.equal(result.truncated, true)
    seam.stdout.emit('error', new Error('late after budget'))
    await tick()
    await tick()
    assert.deepEqual(unhandled, [])
  } finally { process.off('unhandledRejection', listener); seam.stdout.emit('end') }
})

test('F039 RED：waitForExit 不结束也按 signal 有界收尾，再拒绝（不宣称范围已空）', async () => {
  const seam = new OutputErrorSeam()
  seam.onTerminate = () => { seam.stderr.emit('end') }
  let aborted = false
  seam.waitResult = signal => new Promise(resolve => {
    assert.ok(signal, '既有回收尝试必须给 seam waitForExit 中止预算')
    signal.addEventListener('abort', () => { aborted = true; resolve(false) }, { once: true })
  })
  const cause = new Error(READ_MESSAGE)
  seam.onStart = () => { seam.stdout.emit('error', cause) }
  const runner = createLocalRunner(seam)
  const result = runner.run({ ...RUN, timeoutMs: 12000 }).then(value => ({ value }), error => ({ error }))
  try {
    const outcome = await within(result, 7000, '有界回收不能拖到运行超时')
    assert.equal(aborted, true, '等已有 waitForExit 中止尝试完成才结算')
    assert.ok('error' in outcome)
    readError(outcome.error, 'stdout', cause)
    assert.doesNotMatch(outcome.error.message, /range.*empty|范围.*已空/u)
  } finally { seam.waitResult = async () => false; seam.finish(); await result; await runner.disposeAll() }
})

test('F039 RED：真实 local 读取故障拒绝时，自报父 / 孙 pid 均已死（同 runner 探针）', async () => {
  const local = new LocalSubprocessRuntime(new Context())
  const cause = new Error(READ_MESSAGE)
  const reported = deferred<{ selfPid: number; grandchildPid: number; host: string }>()
  let inject = true
  const seam: SubprocessRuntimeLike = {
    spawn(options): SubprocessHandleLike {
      const handle = local.spawn(options)
      if (!inject) return handle
      inject = false
      const stdout = new EventEmitter()
      let buffer = ''
      handle.stdout?.on('data', chunk => {
        stdout.emit('data', chunk)
        buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        if (buffer.includes('\n')) {
          reported.resolve(JSON.parse(buffer.trim()))
          setImmediate(() => { stdout.emit('error', cause) })
        }
      })
      handle.stdout?.on('end', () => { stdout.emit('end') })
      handle.stdout?.on('close', () => { stdout.emit('close') })
      handle.stdout?.on('error', error => { stdout.emit('error', error) })
      return { stdin: handle.stdin, stdout, stderr: handle.stderr, done: handle.done, terminate: () => { handle.terminate() }, waitForExit: signal => handle.waitForExit(signal) }
    },
  }
  const runner = createLocalRunner(seam)
  const fixture = `
    const grandchild = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    console.log(JSON.stringify({ selfPid: process.pid, grandchildPid: grandchild.pid, host: require('node:os').hostname() }))
    setInterval(() => {}, 1000)
  `
  const outcome = runner.run({ argv: [process.execPath, '-e', fixture], cwd: process.cwd(), timeoutMs: 600 }).then(value => ({ value }), error => ({ error }))
  try {
    const pids = await within(reported.promise, 4000, '夹具两代自报 pid')
    assert.ok(Number.isInteger(pids.selfPid) && pids.selfPid > 0)
    assert.ok(Number.isInteger(pids.grandchildPid) && pids.grandchildPid > 0)
    assert.ok(pids.host.length > 0)
    const result = await within(outcome, 8000, '真实 local 读取失败收尾')
    const probe = await runner.run({
      argv: [process.execPath, '-e', `console.log(JSON.stringify([${pids.selfPid},${pids.grandchildPid}].map(pid => { try { process.kill(pid, 0); return true } catch { return false } })))`],
      cwd: process.cwd(), timeoutMs: 4000,
    })
    assert.deepEqual(JSON.parse(probe.lines[0]!), [false, false], `host=${pids.host} 两代必须回收`)
    assert.ok('error' in result, '真实读取故障不能只返回 timeout / 正常片段')
    readError(result.error, 'stdout', cause)
  } finally { await runner.disposeAll(); await outcome }
})
