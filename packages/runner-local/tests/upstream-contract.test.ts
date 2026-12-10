/**
 * T007b / IR-002 / NFR-001 —— `@deepseek-ai/dsh-subprocess` 的上游契约测试（fail-loud）。
 *
 * Orkest 的进程能力全部建在这条 seam 上，所以「seam 还行不行」必须由**产品包的测试**回答，
 * 而不是靠 spike 的结论长期代答（F001 检视 `partial-symmetric-fix` 的教训：两套判定并存必然漂移）。
 *
 * 三条上游契约（任一条不成立即红，并在消息里写清缺了什么，不得跳过成绿）：
 *   C1 `spawn` 同步返回 handle；
 *   C2 pipe 模式给出 stdin / stdout / stderr；
 *   C3 `terminate()` 回收 managed range（含孙进程）。
 *
 * 加一条本包契约（C4）：真实 provider 仍满足 `SubprocessRuntimeLike`（编译期断言 + 运行期跑通
 * `run` / `detect`），这是 T007 的「不自己 spawn」在类型层面站得住的前提。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createLocalRunner } from '../src/index.ts'
import type { SubprocessRuntimeLike } from '../src/index.ts'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const NODE = process.execPath

const NL = 'String.fromCharCode(10)'

const ECHO_FIXTURE = `
const NL = ${NL}
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  let index
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (!line.trim()) continue
    process.stdout.write(JSON.stringify({ echo: JSON.parse(line).n }) + NL)
  }
})
setInterval(() => {}, 1000)
`

const TREE_FIXTURE = `
const { spawn } = require('node:child_process')
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
process.stdout.write(JSON.stringify({ selfPid: process.pid, grandchildPid: grandchild.pid }) + ${NL})
setInterval(() => {}, 1000)
`

const PIPE_STDIO = { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } as const

/** 最小 Cordis 容器 + 本机 provider（探针已证明无需完整 dsh profile）。 */
function makeSeam(): { ctx: Context; runtime: LocalSubprocessRuntime } {
  const ctx = new Context()
  return { ctx, runtime: new LocalSubprocessRuntime(ctx) }
}

function readLine(stream: NodeJS.ReadableStream, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      reject(new Error(`readLine 超时 ${ms}ms（已收到 ${JSON.stringify(buffer)}）`))
    }, ms)
    stream.on('data', (chunk: unknown) => {
      buffer += String(chunk)
      const index = buffer.indexOf('\n')
      if (index < 0) return
      clearTimeout(timer)
      resolve(buffer.slice(0, index))
    })
  })
}

test('C1：spawn 同步返回 live handle（不是 Promise）', async () => {
  const { runtime } = makeSeam()
  const handle = runtime.spawn({ argv: [NODE, '-e', ECHO_FIXTURE], cwd: PACKAGE_ROOT, stdio: PIPE_STDIO, graceMs: 2000 })

  assert.equal(handle instanceof Promise, false, 'spawn 必须同步返回 handle；返回 Promise 说明上游契约变了')
  assert.equal(typeof handle.terminate, 'function', 'handle 缺 terminate()：managed range 回收无从谈起')
  assert.equal(typeof handle.waitForExit, 'function', 'handle 缺 waitForExit()：range 是否空掉无从观测')
  assert.ok(handle.done instanceof Promise, 'handle 缺 done：退出结论无从获取')

  handle.terminate()
  await handle.waitForExit(AbortSignal.timeout(8000))
})

test('C2：pipe 模式给出 stdin / stdout / stderr，且行往返即时', async () => {
  const { runtime } = makeSeam()
  const handle = runtime.spawn({ argv: [NODE, '-e', ECHO_FIXTURE], cwd: PACKAGE_ROOT, stdio: PIPE_STDIO, graceMs: 2000 })
  try {
    assert.ok(handle.stdin, 'pipe 模式必须给出 stdin；缺了就无法把 JSON-RPC / stream-json 写进 CLI')
    assert.ok(handle.stdout, 'pipe 模式必须给出 stdout；缺了就只能走有界 collect，流式会被截断')
    assert.ok(handle.stderr, 'pipe 模式必须给出 stderr')

    handle.stdin.write(JSON.stringify({ n: 41 }) + '\n')
    const echoed = JSON.parse(await readLine(handle.stdout, 8000)) as { echo: number }
    assert.equal(echoed.echo, 41, '写入 stdin 后必须逐行回显（协议往返成立）')
  } finally {
    handle.terminate()
    await handle.waitForExit(AbortSignal.timeout(8000))
  }
})

test('C3：terminate() 回收 managed range——孙进程不得存活', async () => {
  const { runtime } = makeSeam()
  const handle: SubprocessHandle = runtime.spawn({
    argv: [NODE, '-e', TREE_FIXTURE],
    cwd: PACKAGE_ROOT,
    stdio: PIPE_STDIO,
    graceMs: 2000,
  })
  assert.ok(handle.stdout, '需要 stdout 读取两代 pid')
  const { grandchildPid } = JSON.parse(await readLine(handle.stdout, 8000)) as { grandchildPid: number }

  const aliveBefore = await runtimeIsAlive(runtime, grandchildPid)
  assert.equal(aliveBefore, true, 'terminate 之前孙进程必须存活（否则本用例什么都没测到）')

  handle.terminate()
  const emptied = await handle.waitForExit(AbortSignal.timeout(8000))
  assert.equal(emptied, true, 'waitForExit 必须在限时内报告 managed range 已空')
  assert.equal(await runtimeIsAlive(runtime, grandchildPid), false, `孙进程 pid=${grandchildPid} 在 terminate 后仍存活`)
})

/** 用同一个 seam 起一个探针进程判断 pid 存活（结论不跨机器假设）。 */
async function runtimeIsAlive(runtime: LocalSubprocessRuntime, pid: number): Promise<boolean> {
  const handle = runtime.spawn({
    argv: [NODE, '-e', `try { process.kill(${pid}, 0); console.log('ALIVE') } catch { console.log('DEAD') }`],
    cwd: PACKAGE_ROOT,
    stdio: PIPE_STDIO,
    graceMs: 2000,
  })
  if (!handle.stdout) return false
  const line = await readLine(handle.stdout, 8000)
  await handle.done.catch(() => undefined)
  return line.trim() === 'ALIVE'
}

test('C4：真实 provider 仍满足 SubprocessRuntimeLike，且能跑通 run / detect', async () => {
  const { runtime } = makeSeam()
  // 编译期断言：上游 provider 的形状漂移会让 `npm run typecheck` 变红，而不是运行期才炸。
  const seam: SubprocessRuntimeLike = runtime
  const runner = createLocalRunner(seam, { runtimeId: 'local' })

  const result = await runner.run({ argv: [NODE, '-e', "console.log('bridge-ok')"], cwd: PACKAGE_ROOT, timeoutMs: 8000 })
  assert.equal(result.code, 0, `经 seam 的 run 必须拿到退出码：${JSON.stringify(result)}`)
  assert.deepEqual([...result.lines], ['bridge-ok'])

  const detection = await runner.detect({
    executorId: 'node',
    binEnv: 'ORKEST_UPSTREAM_UNSET_BIN',
    binNames: [basename(NODE)],
  })
  assert.equal(detection.state, 'online', `detect 必须走 seam 的 resolveExecutable：${JSON.stringify(detection)}`)
  assert.equal(detection.version, process.version.replace(/^v/u, ''))
})
