/**
 * 回归（2026-10-17，远端 Linux CI 发现）：`ToolLedger.inputOrWait` 的等待计时器不得 unref。
 *
 * 等的是一次真实审批所需的入参（至多 timeoutMs）。计时器 unref 时，若事件循环里只剩它，进程会在等待中途
 * 退出、审批决定被吞掉——Node 22 的测试运行器即把 host-tools「缓存里没有入参」用例判为事件循环已排空；
 * 本地 Node 24 的运行器会多撑住事件循环，掩盖了它。这里在子进程里只留这一个等待，与 Node 版本无关地断言
 * 进程一直等到超时、拿到 undefined 才退出。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url))
const MAPPING = pathToFileURL(fileURLToPath(new URL('../src/mapping.ts', import.meta.url))).href

test('inputOrWait 的等待让进程保持存活直到超时（计时器不 unref）', () => {
  const script = [
    `import { ToolLedger } from ${JSON.stringify(MAPPING)}`,
    `const value = await new ToolLedger().inputOrWait('call_without_input', 200)`,
    `console.log('resolved:' + String(value))`,
  ].join('\n')
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    timeout: 10_000,
  })
  // unref 时：顶层 await 永不落定，Node 以 13（unsettled top-level await）退出，stdout 为空。
  assert.equal(run.status, 0, `exit ${String(run.status)}\n${run.stderr}`)
  assert.match(run.stdout, /resolved:undefined/u)
})
