/**
 * T007 / NFR-001 / AC-010 —— 本机运行时的进程生命周期（经 `ctx.subprocess`）。
 *
 * 本文件断言的四件事都是 spec §3 边界场景的落点：输出必须**按行即时**到达（不是跑完才给）、
 * `terminate()` 作用域是 managed range（含孙进程，不留孤儿）、外部 kill 有稳定结论、
 * 握手超时如实报告且回收进程。
 *
 * 自带三条纪律：
 * 1. 进程只经 `createLocalRunner` 拉起（`SubprocessRuntimeLike`）；本文件不 import
 *    `node:child_process` 去 spawn，也没有其它 spawn 通道。
 * 2. 结论必须自带「谁在跑」的证据：被测进程自己把 pid 打到 stdout，存活检查用**同一个 runner**
 *    再拉一个探针进程去 `process.kill(pid, 0)`。不假设本机 pid 空间（远程 provider 下本机
 *    `process.kill` 查的是错的那台机器——P-SUBPROC 探针的假阳性就是这么来的）。
 * 3. 夹具脚本里的 `require('node:child_process')` 是**被测进程**用来生孙进程的，不是 runner
 *    的 spawn 通道；结构断言只扫 `packages/runner-local/src/**`（见最后一个用例）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createLocalRunner, DISPOSE_ALL_BUDGET_MS } from '../src/index.ts'
import type { LocalRunner, ManagedProcess } from '../src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = dirname(HERE)
const SRC_ROOT = join(PACKAGE_ROOT, 'src')

/** 新建一个最小 Cordis 容器 + 本机 provider，并把它薄适配成 LocalRunner。 */
function makeRunner(): LocalRunner {
  const ctx = new Context()
  const runtime = new LocalSubprocessRuntime(ctx)
  return createLocalRunner(runtime)
}

const NL = 'String.fromCharCode(10)'

/**
 * 常驻 echo 进程：首行自报 `pid` 与 `host`，之后逐行回显 `{n}`。
 * 脚本内联为 `node -e` 实参（spike 的教训：不吃本机文件路径，local/ssh 才同构）。
 */
const ECHO_FIXTURE = `
const NL = ${NL}
let buffer = ''
process.stdout.write(JSON.stringify({ pid: process.pid, host: require('node:os').hostname() }) + NL)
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

/** 一个不会说任何话的常驻进程：把自己的 pid 写进 argv[1] 指定的文件（旁路，不占 stdout）。 */
const SILENT_FIXTURE = `
require('node:fs').writeFileSync(process.argv[1], String(process.pid))
setInterval(() => {}, 1000)
`

/** 拉一个孙进程并自报两代 pid，然后自己保持存活。 */
const TREE_FIXTURE = `
const { spawn } = require('node:child_process')
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
process.stdout.write(JSON.stringify({ selfPid: process.pid, grandchildPid: grandchild.pid, host: require('node:os').hostname() }) + ${NL})
setInterval(() => {}, 1000)
`

/** 把一个多字节字符拆成两次 write（中间隔 60ms），验证 utf8 解码跨 chunk。 */
const SPLIT_UTF8_FIXTURE = `
process.stdout.write(Buffer.from([0xe4, 0xb8]))
setTimeout(() => { process.stdout.write(Buffer.from([0xad, 0x0a])) }, 60)
setInterval(() => {}, 1000)
`

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}：${ms}ms 内没有结论`)), ms)
  })
  return Promise.race([work, guard]).finally(() => clearTimeout(timer))
}

/** 读下一行；`done` 视为失败（对方提前结束）。 */
async function nextLine(child: ManagedProcess, ms: number, what: string): Promise<string> {
  const iterator = child.lines[Symbol.asyncIterator]()
  const step = await withTimeout(iterator.next(), ms, what)
  assert.equal(step.done, false, `${what}：行流提前结束（进程已退出=${child.exited}）`)
  return step.value
}

/** 在**被测进程所在的那台机器**上判断 pid 是否存活（同一个 runner 拉探针）。 */
async function isAlive(runner: LocalRunner, pid: number): Promise<boolean> {
  const result = await runner.run({
    argv: [
      process.execPath,
      '-e',
      `try { process.kill(${pid}, 0); console.log('ALIVE') } catch { console.log('DEAD') }`,
    ],
    cwd: PACKAGE_ROOT,
    timeoutMs: 8000,
  })
  assert.equal(result.timedOut, false, `存活探针超时（stderr=${result.stderr}）`)
  return result.lines[0]?.trim() === 'ALIVE'
}

test('NFR-001：lines 按行即时到达（不是跑完才给），且能回写 stdin', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', ECHO_FIXTURE], cwd: PACKAGE_ROOT })
  try {
    const announced = JSON.parse(await nextLine(child, 8000, '首行未即时到达')) as { pid: number; host: string }
    assert.ok(Number.isInteger(announced.pid) && announced.pid > 0, `被测进程必须自报 pid，实收 ${announced.pid}`)
    assert.equal(child.exited, false, '首行到达时进程必须仍然存活——否则「即时」是假的（输出被攒到退出）')

    child.write(JSON.stringify({ n: 7 }) + '\n')
    const echoed = JSON.parse(await nextLine(child, 8000, '回显未到达')) as { echo: number }
    assert.equal(echoed.echo, 7, `回写 stdin 后必须逐行回显（跑在 ${announced.host} 上）`)
    assert.equal(child.exited, false, '回显后进程仍应存活')
  } finally {
    await child.terminate()
  }
})

test('NFR-001：terminate() 后 waitForExit() 限时返回，且进程真的退出', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', ECHO_FIXTURE], cwd: PACKAGE_ROOT })
  const announced = JSON.parse(await nextLine(child, 8000, '首行未到达')) as { pid: number }

  const startedAt = Date.now()
  await child.terminate()
  const emptied = await child.waitForExit(AbortSignal.timeout(5000))
  const elapsed = Date.now() - startedAt

  assert.equal(emptied, true, 'terminate 之后 managed range 必须是空的')
  assert.ok(elapsed < 5000, `waitForExit 必须在限时内返回，实测 ${elapsed}ms`)
  assert.equal(child.exited, true, '退出后 exited 必须为 true')
  assert.equal(await isAlive(runner, announced.pid), false, `pid ${announced.pid} 在 terminate 后仍存活（孤儿进程）`)
})

test('AC-010：外部 SIGKILL 后 exit / exited 给出稳定结论，terminate() 不抛', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', ECHO_FIXTURE], cwd: PACKAGE_ROOT })
  const announced = JSON.parse(await nextLine(child, 8000, '首行未到达')) as { pid: number }

  // 测试进程与被测进程同机，允许直接用 node 的 signal（探针实测 done 落 {exitCode:null,signal:'SIGKILL'}）。
  process.kill(announced.pid, 'SIGKILL')
  const outcome = await withTimeout(child.exit, 8000, '外部 kill 后 exit 未给出结论')

  assert.equal(outcome.code, null, '被信号杀死时退出码必须是 null（seam 的 SubprocessOutcome 口径）')
  assert.equal(child.exited, true, '外部 kill 后 exited 必须为 true')
  assert.equal(await isAlive(runner, announced.pid), false, '被杀的进程不得存活')
  await child.terminate() // 已死之上再 terminate：必须幂等且不抛
})

test('AC-010：握手超时（run timeoutMs）如实报告 timedOut 并回收进程', async () => {
  const runner = makeRunner()
  const pidFile = join(mkdtempSync(join(tmpdir(), 'orkest-runner-local-')), 'pid')
  const startedAt = Date.now()
  const result = await runner.run({
    argv: [process.execPath, '-e', SILENT_FIXTURE, pidFile],
    cwd: PACKAGE_ROOT,
    timeoutMs: 300,
  })
  const elapsed = Date.now() - startedAt

  assert.equal(result.timedOut, true, `不说话的进程必须超时，实收 ${JSON.stringify(result)}`)
  assert.ok(elapsed < 8000, `超时必须在限时内返回（不挂起），实测 ${elapsed}ms`)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  assert.ok(Number.isInteger(pid) && pid > 0, '夹具必须自报 pid')
  assert.equal(await isAlive(runner, pid), false, `握手超时后 pid ${pid} 仍存活（未回收）`)
})

test('NFR-001：terminate() 回收 managed range——孙进程不得存活', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', TREE_FIXTURE], cwd: PACKAGE_ROOT })
  const announced = JSON.parse(await nextLine(child, 8000, '两代 pid 未到达')) as {
    grandchildPid: number
    host: string
  }
  assert.ok(announced.grandchildPid > 0, '夹具必须自报孙进程 pid')
  assert.equal(await isAlive(runner, announced.grandchildPid), true, 'terminate 之前孙进程必须存活')

  await child.terminate()
  const emptied = await child.waitForExit(AbortSignal.timeout(8000))
  assert.equal(emptied, true, 'range 必须空掉（waitForExit 等的是 range 而不是单条命令）')
  assert.equal(
    await isAlive(runner, announced.grandchildPid),
    false,
    `孙进程 pid=${announced.grandchildPid}（host=${announced.host}）在 terminate 后仍存活`,
  )
})

/** 不理 SIGTERM 的常驻进程（只有 seam 的 SIGKILL 升级能收掉它）：首行自报 pid。 */
const STUBBORN_FIXTURE = `
process.on('SIGTERM', () => {})
process.stdout.write(JSON.stringify({ pid: process.pid }) + ${NL})
setInterval(() => {}, 1000)
`

test('F033 FR-012：disposeAll 有上限——不理 SIGTERM 的进程不把插件卸载拖过预算；seam 照样在 graceMs 后升级 SIGKILL 收掉它', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', STUBBORN_FIXTURE], cwd: PACKAGE_ROOT, graceMs: 4500 })
  const { pid } = JSON.parse(await nextLine(child, 8000, '自报 pid 未到达')) as { pid: number }
  const t0 = Date.now()
  await runner.disposeAll()
  const elapsed = Date.now() - t0
  assert.equal(DISPOSE_ALL_BUDGET_MS, 2500)
  assert.ok(elapsed >= DISPOSE_ALL_BUDGET_MS - 100 && elapsed < DISPOSE_ALL_BUDGET_MS + 1000, `到预算即返回（实际 ${elapsed}ms，预算 ${DISPOSE_ALL_BUDGET_MS}ms）`)
  assert.equal(await child.waitForExit(AbortSignal.timeout(8000)), true, 'seam 的 SIGKILL 升级照样把它收掉')
  const probe = makeRunner()
  assert.equal(await isAlive(probe, pid), false, `pid=${pid} 在 graceMs 之后仍存活`)
})

test('NFR-001：utf8 解码跨 chunk，不把多字节字符拆坏', async () => {
  const runner = makeRunner()
  const child = runner.spawn({ argv: [process.execPath, '-e', SPLIT_UTF8_FIXTURE], cwd: PACKAGE_ROOT })
  try {
    assert.equal(await nextLine(child, 8000, '跨 chunk 的多字节行未到达'), '中')
  } finally {
    await child.terminate()
  }
})

/** 一个源码目录下真实导入 child_process 的文件（注释里提到不算）；目录里没有 .ts 源文件直接判红，防扫描假绿。 */
function childProcessImporters(srcRoot: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.ts')) files.push(path)
    }
  }
  walk(srcRoot)
  assert.ok(files.length > 0, `${srcRoot} 下没有任何 .ts 源文件——扫描会假绿，必须先有源码`)
  // 只认真实导入形态（静态 from / 副作用 import / 动态 import() / require），避免把注释里提到 node:child_process 也算违规。
  const patterns = [
    /from\s+['"](?:node:)?child_process['"]/u,
    /import\s+['"](?:node:)?child_process['"]/u,
    /import\(\s*['"](?:node:)?child_process['"]\s*\)/u,
    /require\(\s*['"](?:node:)?child_process['"]\s*\)/u,
  ]
  return files.filter(file => patterns.some(pattern => pattern.test(readFileSync(file, 'utf8'))))
}

test('静默失效清单第 1 条：packages/runner-local/src/** 不得 import node:child_process', () => {
  const offenders = childProcessImporters(SRC_ROOT).map(file => file.replace(`${PACKAGE_ROOT}/`, ''))
  assert.deepEqual(
    offenders,
    [],
    `本机运行时的 spawn / 回收 / 输出捕获必须全部经 ctx.subprocess（design §2 职责表）。违规文件：${offenders.join(', ')}`,
  )
})

test('静默失效清单第 1 条：全部执行器适配器 packages/executor-*/src/** 不得 import node:child_process（F037-CODE-002）', () => {
  const packagesRoot = join(PACKAGE_ROOT, '..')
  const executors = readdirSync(packagesRoot).filter(name => name.startsWith('executor-')).sort()
  // 当前已有的执行器包都必须在扫描范围里；新加的执行器包（如 F008 的 executor-zcode）自动纳入。
  for (const known of ['executor-acp', 'executor-claude-code', 'executor-codex', 'executor-opencode', 'executor-shared']) {
    assert.ok(executors.includes(known), `${known} 不在扫描范围里`)
  }
  const offenders = executors.flatMap(name => childProcessImporters(join(packagesRoot, name, 'src')).map(file => file.replace(`${packagesRoot}/`, '')))
  assert.deepEqual(offenders, [], `执行器适配器的进程一律经 ctx.subprocess（ADR-0009 P-SUBPROC）。违规文件：${offenders.join(', ')}`)
})

test('静默失效清单第 1 条：工作区快照的 git 也经 ctx.subprocess——packages/workspace-snapshot/src 与 packages/core-service/src 不得 import node:child_process（F015 T027）', () => {
  const packagesRoot = join(PACKAGE_ROOT, '..')
  const offenders = ['workspace-snapshot', 'core-service'].flatMap(name => childProcessImporters(join(packagesRoot, name, 'src')).map(file => file.replace(`${packagesRoot}/`, '')))
  assert.deepEqual(offenders, [], `快照的 git 一律经 ctx.subprocess（ADR-0009 P-SUBPROC，F015 design §7）。违规文件：${offenders.join(', ')}`)
})
