/**
 * F008 T014 / FR-006 / IR-002 / AC-005 —— zcode 可应答提问的真实 CLI 冒烟（产品包 `createZcodeAdapter` + 真实 runner）。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/zcode-question.test.ts`（花额度，约 2 轮）。
 * 触发方法按 spec IR-002：偏好 `askUserQuestionAutoResolutionEnabled = false`（适配器固定下发），提示词明确要求用 AskUserQuestion 提问；
 * 首个请求**延迟 5 秒**作答，运行时按 1s / 2s / 4s 以新 wire id 重发同一 `requestId`——适配器只出一条 `input_request`。
 * 覆盖：一次请求两题（单选答自由文本 + 多选答两项），答前 `awaiting_input`，作答回到同一轮；跳过（`decline`）后该轮继续并正常结束；
 * 用户 `~/.zcode/cli/config.json` 前后哈希一致（#17）。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterProbe, ExecutorEvent } from '@qiaozhi/orkest-contracts'
import { createZcodeAdapter } from '@qiaozhi/orkest-executor-zcode'
import type { ZcodeAdapterHandle } from '@qiaozhi/orkest-executor-zcode'

import { SMOKE_DISABLED_REASON, SMOKE_ENABLED, makeRunner } from './f002-harness.ts'
import type { SmokeEnv } from './f002-harness.ts'
import { EventReader, driveTurn, modelServiceBlocked, untilReady, zcodeConfigHash } from './support/zcode-smoke.ts'
import type { TurnRun } from './support/zcode-smoke.ts'

const WORKSPACE = mkdtempSync(join(tmpdir(), 'zcode-f008-question-'))
const DB_ROOT = mkdtempSync(join(tmpdir(), 'zcode-f008-question-db-'))
const HASH_BEFORE = zcodeConfigHash()

let env: SmokeEnv | undefined
let handle: ZcodeAdapterHandle | undefined
let probe: AdapterProbe | undefined
let setupError: unknown
const runs: Record<string, TurnRun> = {}

const kinds = <K extends ExecutorEvent['kind']>(run: TurnRun | undefined, kind: K) => (run?.events ?? []).filter((e): e is Extract<ExecutorEvent, { kind: K }> => e.kind === kind)

before(async () => {
  if (!SMOKE_ENABLED) return
  env = makeRunner('local-smoke-zcode-question')
  handle = createZcodeAdapter({ runner: env.runner, sessionDbRoot: DB_ROOT })
  try {
    probe = await handle.adapter.probe()
    if (probe.state === 'offline') return
    const session = await handle.adapter.open({
      executionId: 'f008-question', workspace: WORKSPACE,
      prompt: '用 AskUserQuestion 工具一次问我两个问题：第一题（单选）问我最喜欢的颜色，选项 red、blue；第二题（多选）问我喜欢哪些水果，选项 apple、pear、plum。拿到回答后只回答一行：COLOR=<颜色> FRUITS=<水果，逗号分隔>。不要使用其它工具。',
    })
    const it = new EventReader(session.events)
    await untilReady(it)
    runs['accept'] = await driveTurn(session, it, {
      inputDelayMs: 5_000,
      onInput: event => {
        const [single, multi] = event.questions ?? []
        const answers: Record<string, string | string[]> = {}
        if (single !== undefined) answers[single.id] = 'teal'
        if (multi !== undefined) answers[multi.id] = multi.options.slice(0, 2).map(o => o.id)
        return { action: 'accept', answers }
      },
    })
    await session.continue('用 AskUserQuestion 工具问我最喜欢的数字，选项 1、2。如果我没有回答（跳过了提问），就只回答 SKIPPED_OK。不要使用其它工具。')
    runs['decline'] = await driveTurn(session, it, { onInput: () => ({ action: 'decline' }) })
    await session.dispose()
  } catch (error) {
    setupError = error
  }
}, { timeout: 1_800_000 })

after(async () => {
  await handle?.disposeProcesses()
  await env?.dispose()
  const hashAfter = zcodeConfigHash()
  rmSync(WORKSPACE, { recursive: true, force: true })
  rmSync(DB_ROOT, { recursive: true, force: true })
  assert.equal(hashAfter, HASH_BEFORE, '用户 ~/.zcode/cli/config.json 在冒烟前后不一致（静默失效 #17）')
})

function skipped(t: { skip(message: string): void }, run?: TurnRun): boolean {
  let reason: string | undefined
  if (!SMOKE_ENABLED) reason = SMOKE_DISABLED_REASON
  else if (probe === undefined) reason = `zcode 探测未完成：${String(setupError)}`
  else if (probe.state === 'offline') reason = `zcode 不可用：${probe.offlineReason ?? '未给原因'}（跳过，不计为通过）`
  else if (run !== undefined) reason = modelServiceBlocked(run)
  if (reason !== undefined) t.skip(reason)
  return reason !== undefined
}

test('多题提问：一次请求两题（第二题多选）；延迟作答时重发被去重（只一条可应答 input_request）；先 awaiting_input，作答回到同一轮', t => {
  if (skipped(t, runs['accept'])) return
  assert.equal(setupError, undefined, String(setupError))
  const run = runs['accept']!
  const asks = kinds(run, 'input_request').filter(e => e.answerable !== false)
  assert.equal(asks.length, 1, JSON.stringify(asks))
  assert.equal(asks[0]!.questions?.length, 2, JSON.stringify(asks[0]))
  assert.equal(asks[0]!.questions?.[1]?.multiSelect, true)
  assert.ok(run.events.some(e => e.kind === 'status' && e.state === 'awaiting_input'))
  assert.ok(run.finished, run.errors.join(' | '))
  assert.equal(kinds(run, 'turn_completed').length, 1, '作答后同一轮继续，不另起一轮')
  assert.match(run.text, /teal/iu)
  assert.match(run.text, /apple/iu)
  assert.match(run.text, /pear/iu)
})

test('跳过：decline 后该轮继续并正常结束', t => {
  if (skipped(t, runs['decline'])) return
  const run = runs['decline']!
  assert.ok(kinds(run, 'input_request').length > 0, '模型应发起提问')
  assert.ok(run.finished, run.errors.join(' | '))
  assert.match(run.text, /SKIPPED_OK/u)
})

test('#17：冒烟期间用户 ~/.zcode/cli/config.json 未被改写', t => {
  if (skipped(t)) return
  assert.equal(zcodeConfigHash(), HASH_BEFORE)
})
