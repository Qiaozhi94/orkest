/**
 * F033 T049 / FR-016 / AC-016 —— claude 模型目录的结论分级：
 * 读到模型清单才报 `catalog.state = verified`；查询失败 / 超时 / 解析不出一律 `unknown` + 原因，
 * 且**不写 10 分钟缓存**（未知结论不进任何复用缓存），下次探测重新问 CLI。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RunResult, RunSpec } from '@qiaozhi/orkest-runner-local'

import { FakeRunner } from './support/fake-runner.ts'
import { makeAdapter, makeRunner } from './support/harness.ts'
import { outputFaultRunner } from '../../runner-local/tests/support/output-error-seam.ts'

const INIT_REPLY = JSON.stringify({
  type: 'control_response',
  response: { subtype: 'success', request_id: 'orkest-models', response: { models: [{ value: 'default' }, { value: 'opus' }, { value: 'sonnet' }] } },
})
const STREAM = ['--input-format', 'stream-json']
const modelQueries = (runner: FakeRunner): number => runner.runSpecs.filter(s => s.argv.includes('stream-json')).length

test('F033 T049：模型查询成功 → catalog verified', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: STREAM, lines: [INIT_REPLY] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.deepEqual(info.availableModels, ['opus', 'sonnet'])
  assert.deepEqual(info.catalog, { state: 'verified' })
})

test('F033 T049：模型查询失败（非零退出、无应答）→ 在线 + catalog unknown + 原因；不写缓存，下次重问并转 verified', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner)
  const first = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(first.state, 'online')
  assert.equal(first.availableModels, undefined)
  assert.equal(first.catalog?.state, 'unknown')
  assert.match(first.catalog?.reason ?? '', /模型/u, `原因必须写明：${JSON.stringify(first.catalog)}`)

  runner.replies.push({ argvHas: STREAM, lines: [INIT_REPLY] })
  const second = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(modelQueries(runner), 2, '失败结论不得进 10 分钟缓存')
  assert.deepEqual(second.catalog, { state: 'verified' })
  assert.deepEqual(second.availableModels, ['opus', 'sonnet'])
})

test('F033 T049：模型查询超时 → catalog unknown（原因写明超时）且不缓存', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: STREAM, lines: [], timedOut: true })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /超时/u)
  await adapter.probe()
  assert.equal(modelQueries(runner), 2, '超时结论不得进缓存')
})

test('F033 T049：runner.run 抛错 → catalog unknown 带异常原文且不缓存', async () => {
  class ThrowingRunner extends FakeRunner {
    override run(spec: RunSpec): Promise<RunResult> {
      if (spec.argv.includes('stream-json')) {
        this.runSpecs.push(spec)
        return Promise.reject(new Error('subprocess seam 拒绝'))
      }
      return super.run(spec)
    }
  }
  const runner = new ThrowingRunner(makeRunner().detection)
  runner.replies.push(...makeRunner().replies)
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.state, 'online')
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /subprocess seam 拒绝/u)
  await adapter.probe()
  assert.equal(modelQueries(runner), 2)
})

test('F033 T049：应答里没有模型清单（解析不出）→ catalog unknown，不当作「目录为空」', async () => {
  const runner = makeRunner()
  runner.replies.push({ argvHas: STREAM, lines: ['{"type":"system","subtype":"init"}'] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.catalog?.state, 'unknown')
  assert.equal(info.availableModels, undefined)
})

test('F033 T049：离线（未登录）不谈目录：不报 catalog', async () => {
  const runner = makeRunner()
  runner.replies.length = 0
  runner.replies.push({ argvHas: ['auth', 'status'], lines: [JSON.stringify({ loggedIn: false })] })
  const adapter = makeAdapter(runner)
  const info = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(info.state, 'offline')
  assert.equal(info.catalog, undefined)
})

test('F039 RED：Claude 模型应答经实际 runner 读错 → unknown；恢复后重问并转 verified', async () => {
  class ReadFaultRunner extends FakeRunner {
    fail = true
    readonly actual = outputFaultRunner(INIT_REPLY + '\n', 'stderr')
    override run(spec: RunSpec): Promise<RunResult> {
      if (this.fail && spec.argv.includes('stream-json')) {
        this.runSpecs.push(spec)
        return this.actual.run(spec)
      }
      return super.run(spec)
    }
  }
  const runner = new ReadFaultRunner(makeRunner().detection)
  runner.replies.push(...makeRunner().replies, { argvHas: STREAM, lines: [INIT_REPLY] })
  const adapter = makeAdapter(runner)
  const first = await adapter.runtimeInfo(await adapter.probe())
  runner.fail = false
  const second = await adapter.runtimeInfo(await adapter.probe())
  assert.equal(first.state, 'online')
  assert.equal(first.catalog?.state, 'unknown')
  assert.equal(first.availableModels, undefined)
  assert.match(first.catalog?.reason ?? '', /stderr/u)
  assert.equal(modelQueries(runner), 2, '读取拒绝不缓存合法应答片段')
  assert.deepEqual(second.catalog, { state: 'verified' })
  assert.deepEqual(second.availableModels, ['opus', 'sonnet'])
})
