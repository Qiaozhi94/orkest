/**
 * T006 / FR-009 / US-005 / AC-008 —— CLI 探测与有界运行。
 *
 * 「假的可执行文件」= 本机 `node`：`node --version` 是稳定输出，且版本号可以用同一个
 * 二进制的 `process.version` 反证（结论由证据推导，不是抄一个常量进断言）。
 *
 * 覆盖 spec §3 的边界场景：缺 CLI 时该 adapter 离线且**不影响另一个**；版本低于已验证范围时
 * 显式告警（`versionWarning` 非空），不得静默按旧协议跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createLocalRunner } from '../src/index.ts'
import type { CliSpec, LocalRunner } from '../src/index.ts'
import { outputFaultRunner } from './support/output-error-seam.ts'

const CWD = dirname(dirname(fileURLToPath(import.meta.url)))
const NODE = process.execPath
const NODE_VERSION = process.version.replace(/^v/u, '')
const NODE_MAJOR = Number(NODE_VERSION.split('.')[0])

/** 指向本机 node 的假 CLI：`binEnv` 与 `binNames` 两条路径都拿它当被测对象。 */
const FAKE_CLI: CliSpec = {
  executorId: 'fake-cli',
  binEnv: 'ORKEST_FAKE_CLI_BIN',
  binNames: ['orkest-fake-cli-not-installed'],
  versionArgs: ['--version'],
  verifiedRange: `>=${NODE_MAJOR}.0.0 <${NODE_MAJOR + 1}.0.0`,
}

/** 版本远高于本机 node 的 range：用于触发「版本低于已验证范围」的显式告警。 */
const UNREACHABLE_RANGE: CliSpec = { ...FAKE_CLI, executorId: 'fake-cli-old', verifiedRange: '>=99.0.0 <100.0.0' }

const MISSING_CLI: CliSpec = {
  executorId: 'missing-cli',
  binEnv: 'ORKEST_FAKE_MISSING_BIN',
  binNames: ['orkest-missing-cli-9f3c'],
  verifiedRange: FAKE_CLI.verifiedRange,
}

function makeRunner(): LocalRunner {
  const ctx = new Context()
  const runtime = new LocalSubprocessRuntime(ctx)
  return createLocalRunner(runtime)
}

test.before(() => {
  process.env.ORKEST_FAKE_CLI_BIN = NODE
  delete process.env.ORKEST_FAKE_MISSING_BIN
})

test('AC-008：detect 经 seam 解析出路径与版本（binEnv 注入的绝对路径）', async () => {
  const runner = makeRunner()
  const detection = await runner.detect(FAKE_CLI)

  assert.equal(detection.executorId, 'fake-cli')
  assert.equal(detection.state, 'online', `期望 online，实收 ${JSON.stringify(detection)}`)
  assert.equal(detection.reason, undefined, 'online 时不得带离线原因')
  assert.equal(detection.path, realpathSync(NODE), '路径必须由 seam 解析（canonical），不是回显入参')
  assert.equal(basename(detection.path ?? ''), basename(NODE))
  assert.equal(detection.version, NODE_VERSION, '版本必须来自 `--version` 实跑输出')
  assert.equal(detection.versionWarning, undefined, `版本在已验证范围内不得告警：${detection.versionWarning}`)
  assert.ok(Number.isFinite(detection.observedAt) && detection.observedAt > 0, '观测时刻必须为真时间戳')
})

test('AC-008：binNames 走 seam 的 PATH 查找（不靠调用方给绝对路径）', async () => {
  const runner = makeRunner()
  const detection = await runner.detect({
    executorId: 'node-on-path',
    binEnv: 'ORKEST_FAKE_UNSET_BIN',
    binNames: [basename(NODE)],
  })

  assert.equal(detection.state, 'online', `PATH 上的 ${basename(NODE)} 必须能解析：${JSON.stringify(detection)}`)
  assert.equal(detection.version, NODE_VERSION)
})

test('AC-008 / US-005.2：缺 CLI 时离线并给出可读原因，且不影响另一侧', async () => {
  const runner = makeRunner()
  const missing = await runner.detect(MISSING_CLI)
  const online = await runner.detect(FAKE_CLI)

  assert.equal(missing.state, 'offline', `缺二进制必须离线，实收 ${JSON.stringify(missing)}`)
  assert.ok((missing.reason ?? '').length > 0, 'offline 必须给出原因')
  assert.match(missing.reason ?? '', /orkest-missing-cli-9f3c/u, '原因必须点名找不到的那个候选')
  assert.equal(missing.path, undefined, '离线时不得报告路径')
  assert.equal(missing.version, undefined, '离线时不得报告版本')

  assert.equal(online.state, 'online', '另一个 adapter 不受缺 CLI 影响')
  assert.equal(online.version, NODE_VERSION)
})

test('NFR-005：版本低于已验证范围时显式告警，而不是静默按旧协议跑', async () => {
  const runner = makeRunner()
  const detection = await runner.detect(UNREACHABLE_RANGE)

  assert.equal(detection.state, 'online', '版本过低是告警不是离线（CLI 仍在，探测要如实）')
  assert.equal(detection.version, NODE_VERSION)
  assert.ok((detection.versionWarning ?? '').length > 0, '版本过低必须有显式告警')
  assert.match(detection.versionWarning ?? '', /99\.0\.0/u, '告警必须写出已验证范围，用户才知道差多少')
})

test('AC-008：run 收集 stdout 行与 stderr，maxLines 截断时如实置 truncated', async () => {
  const runner = makeRunner()

  const ok = await runner.run({
    argv: [NODE, '-e', "console.log('alpha');console.log('beta');console.error('warn-line')"],
    cwd: CWD,
  })
  assert.equal(ok.code, 0)
  assert.deepEqual([...ok.lines], ['alpha', 'beta'])
  assert.match(ok.stderr, /warn-line/u, `stderr 必须原样带回，实收 ${JSON.stringify(ok.stderr)}`)
  assert.equal(ok.timedOut, false)
  assert.equal(ok.truncated, false)

  const capped = await runner.run({
    argv: [NODE, '-e', "for (let i = 0; i < 5; i++) console.log('line' + i)"],
    cwd: CWD,
    maxLines: 3,
  })
  assert.equal(capped.code, 0)
  assert.equal(capped.lines.length, 3, `maxLines 必须生效，实收 ${capped.lines.length} 行`)
  assert.deepEqual([...capped.lines], ['line0', 'line1', 'line2'], '截断保留的是前 N 行')
  assert.equal(capped.truncated, true, '截断必须如实报告，不得静默丢行')
})

test('T006：stdinLines 逐行写入并关闭 stdin（有界运行不需要常驻）', async () => {
  const runner = makeRunner()
  const result = await runner.run({
    argv: [
      NODE,
      '-e',
      "let all='';process.stdin.on('data',(c)=>{all+=c});process.stdin.on('end',()=>console.log(all.trim().split('\\n').length))",
    ],
    cwd: CWD,
    stdinLines: ['one', 'two', 'three'],
  })

  assert.equal(result.code, 0)
  assert.deepEqual([...result.lines], ['3'], 'stdinLines 必须逐行写入且在写完后关闭 stdin')
  assert.equal(result.timedOut, false)
})

test('F039 RED：实际 runner 版本 stdout 读错，即使已有合法版本也报告 offline / protocol', async () => {
  const runner = outputFaultRunner('fixture-cli 2.1.274\n')
  const detection = await runner.detect({ ...FAKE_CLI, binEnv: 'ORKEST_FAKE_F039_VERSION_BIN', binNames: ['/fixture-cli'] })
  assert.equal(detection.state, 'offline', '不能把读取失败前的版本片段报告为 online')
  assert.match(detection.reason ?? '', /protocol/u)
  assert.match(detection.reason ?? '', /stdout/u)
  assert.equal(detection.version, undefined)
})

test('F039 RED：实际 runner 版本 stderr 读错，合法 stdout 版本仍报告 offline / protocol', async () => {
  const runner = outputFaultRunner('fixture-cli 2.1.274\n', 'stderr')
  const detection = await runner.detect({ ...FAKE_CLI, binEnv: 'ORKEST_FAKE_F039_VERSION_BIN', binNames: ['/fixture-cli'] })
  assert.equal(detection.state, 'offline')
  assert.match(detection.reason ?? '', /protocol/u)
  assert.match(detection.reason ?? '', /stderr/u)
  assert.equal(detection.version, undefined)
})
