/**
 * F033 T049 / FR-016 / AC-016 —— OpenCode 模型目录的结论分级：
 * `opencode models` 读到清单才报 `catalog.state = verified`；超时 / 异常 / 解析不出一律 `unknown` + 原因，
 * 且**不写 10 分钟缓存**（照同文件审批探测「失败不缓存」的做法），下次探测重新问 CLI。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RunResult, RunSpec } from '@qiaozhi/orkest-runner-local'

import { AGENT_LIST_ATTEMPTS, OpencodeProfile, createOpencodeAdapter } from '../src/index.ts'
import { FakeRunner, fixture } from './support/fake-runner.ts'
import { outputFaultRunner } from '../../runner-local/tests/support/output-error-seam.ts'

/** `opencode models` 的应答可换的替身；其余命令沿用固件。 */
class ModelsRunner extends FakeRunner {
  modelsReply: (spec: RunSpec) => RunResult | Promise<RunResult> = () => ({ code: 0, lines: this.models, stderr: '', timedOut: false, truncated: false })
  override async run(spec: RunSpec): Promise<RunResult> {
    if (spec.argv[1] === 'models') {
      this.runs.push({ argv: spec.argv, cwd: spec.cwd })
      return this.modelsReply(spec)
    }
    return super.run(spec)
  }
  modelRuns(): number {
    return this.runs.filter(r => r.argv[1] === 'models').length
  }
}

test('F033 T049：opencode models 成功 → catalog verified', async () => {
  const runner = new ModelsRunner()
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo(await profile.probe())
  assert.deepEqual(info.availableModels, ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3'])
  assert.deepEqual(info.catalog, { state: 'verified' })
})

test('F033 T049：opencode models 超时 → 在线 + catalog unknown（原因写明超时）；不写缓存，下次重问并转 verified', async () => {
  const runner = new ModelsRunner()
  runner.modelsReply = () => ({ code: 1, lines: [], stderr: '', timedOut: true, truncated: false })
  const profile = new OpencodeProfile({ runner })
  const first = await profile.runtimeInfo(await profile.probe())
  assert.equal(first.state, 'online')
  assert.equal(first.availableModels, undefined)
  assert.equal(first.catalog?.state, 'unknown')
  assert.match(first.catalog?.reason ?? '', /超时/u)

  runner.modelsReply = () => ({ code: 0, lines: runner.models, stderr: '', timedOut: false, truncated: false })
  const second = await profile.runtimeInfo(await profile.probe())
  assert.equal(runner.modelRuns(), 2, '失败结论不得进 10 分钟缓存')
  assert.deepEqual(second.catalog, { state: 'verified' })
})

test('F033 T049：opencode models 抛错 → catalog unknown 带异常原文且不缓存', async () => {
  const runner = new ModelsRunner()
  runner.modelsReply = () => Promise.reject(new Error('subprocess seam 拒绝'))
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo(await profile.probe())
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /subprocess seam 拒绝/u)
  await profile.probe()
  assert.equal(runner.modelRuns(), 2)
})

test('F033 T049：opencode models 输出解析不出模型（非零退出）→ catalog unknown 带退出码，不当作「目录为空」', async () => {
  const runner = new ModelsRunner()
  runner.modelsReply = () => ({ code: 2, lines: ['Error: provider config broken'], stderr: 'boom', timedOut: false, truncated: false })
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo(await profile.probe())
  assert.equal(info.catalog?.state, 'unknown')
  assert.match(info.catalog?.reason ?? '', /退出码 2/u)
  await profile.probe()
  assert.equal(runner.modelRuns(), 2)
})

test('F033 T049：成功结论照常缓存（连续探测只问一次）', async () => {
  const runner = new ModelsRunner()
  const profile = new OpencodeProfile({ runner })
  await profile.probe()
  await profile.probe()
  assert.equal(runner.modelRuns(), 1)
})

test('F033 T049：未探测过就调 runtimeInfo（在线）→ 目录未查询，报 unknown 而不是「不报目录」', async () => {
  const runner = new ModelsRunner()
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo({ state: 'online', capabilities: {}, reasons: {}, observedAt: 1 } as never)
  assert.equal(info.state, 'online')
  assert.equal(info.catalog?.state, 'unknown')
})

test('F033 T049：离线（未登录）不谈目录：不报 catalog', async () => {
  const runner = new ModelsRunner()
  runner.auth = '\u001b[0m\n┌  Credentials\n│\n└  0 credentials\n'
  const profile = new OpencodeProfile({ runner })
  const info = await profile.runtimeInfo(await profile.probe())
  assert.equal(info.state, 'offline')
  assert.equal(info.catalog, undefined)
})

test('F039 RED：opencode models 经实际 runner 读错 → unknown；恢复后再次查询转 verified', async () => {
  const runner = new ModelsRunner()
  const actual = outputFaultRunner(runner.models.join('\n') + '\n', 'stderr')
  runner.modelsReply = spec => actual.run(spec)
  const profile = new OpencodeProfile({ runner })
  const first = await profile.runtimeInfo(await profile.probe())
  runner.modelsReply = () => ({ code: 0, lines: runner.models, stderr: '', timedOut: false, truncated: false })
  const second = await profile.runtimeInfo(await profile.probe())
  assert.equal(first.state, 'online')
  assert.equal(first.catalog?.state, 'unknown')
  assert.equal(first.availableModels, undefined, '合法模型片段也不能作为 verified 清单')
  assert.match(first.catalog?.reason ?? '', /stderr/u)
  assert.equal(runner.modelRuns(), 2, '实际读取拒绝不能进 verified 缓存')
  assert.deepEqual(second.catalog, { state: 'verified' })
})

test('F039 RED：权限表经实际 runner 读错 → protocol，零 ACP / 成员启动', async () => {
  const runner = new FakeRunner()
  const actual = outputFaultRunner(fixture('agent-list-pure-base.txt'), 'stderr')
  runner.agentList = call => actual.run(call)
  const { adapter } = createOpencodeAdapter({ runner })
  // 即使旧产品错误地放行，也立即清理假会话；不存在原生 CLI / ACP 真会话。
  const outcome = await adapter.open({ executionId: 'f039-fault', workspace: '/fixture-workspace', prompt: '' })
    .then(async session => { await session.dispose(); return { session } }, error => ({ error }))
  assert.ok('error' in outcome, '完整合法权限表后 stderr error 仍须拒绝成员启动')
  assert.equal(outcome.error.code, 'protocol')
  assert.match(outcome.error.message, /stderr/u)
  assert.equal(runner.spawns.length, 0, '读取失败在任何 ACP / 成员进程启动之前终止')
})

test('F039 RED：权限探测经实际 runner 读错 → approvals_active=false；失败不缓存', async () => {
  const runner = new FakeRunner()
  const actual = outputFaultRunner(fixture('agent-list-pure-base.txt'), 'stdout')
  runner.agentList = call => actual.run(call)
  const profile = new OpencodeProfile({ runner })
  const first = await profile.probe()
  await profile.probe()
  assert.equal(first.capabilities.approvals_active, false)
  assert.match(first.reasons.approvals_active ?? '', /stdout/u)
  // 失败探测每次重读、不缓存片段权限表。故障 runner 只在第一次读时报错（第一次探测 1 次读、读错不重读）；之后读到退出码 0 的空输出，
  // 按「读不全」重读到上限（BUG-20261021001）——第二次探测共 AGENT_LIST_ATTEMPTS 次。
  assert.equal(runner.agentListRuns().length, 1 + AGENT_LIST_ATTEMPTS, '失败探测每次重读，不缓存片段权限表')
  assert.equal(runner.spawns.length, 0)
})
