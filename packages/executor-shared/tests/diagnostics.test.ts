/**
 * T025 / design §6 — 诊断命令：本机排查用的人工可读面（不调用模型）。
 *
 * 要锁住的是「如实」：缺 CLI / 未登录 / 版本过低 / 额度口径差异都必须出现在文本里，
 * 一个都不能吞——诊断输出的价值就在于它是唯一的人工可读面（F002 期没有工作面）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { EXEC_COMMAND_NAME, defineDiagnosticCommands, formatRuntimeInfo, parseExecInput } from '../src/diagnostics.ts'
import type { DiagnosticResult } from '../src/diagnostics.ts'

const INFO: RuntimeInfo = {
  runtimeId: 'local',
  hostname: 'dev-box',
  kind: 'local',
  state: 'online',
  observedAt: 1,
  adapters: [
    {
      executorId: 'codex',
      runtimeId: 'local',
      state: 'online',
      cliPath: '/usr/local/bin/codex',
      cliVersion: '0.140.0',
      versionWarning: 'codex 0.140.0 低于已验证范围 >=0.150.0：不自动降级协议',
      auth: { mode: 'cli_login', state: 'signed_in' },
      rateLimits: [{ label: '5h', usedPercent: 41 }, { label: '周', usedPercent: 62 }],
      availableModels: ['gpt-5-codex'],
      observedAt: 1,
    },
    {
      executorId: 'claude-code',
      runtimeId: 'local',
      state: 'offline',
      reason: 'missing_binary：claude CLI 未找到',
      rateLimitsNote: 'claude 无对等额度接口：标 unknown，不猜',
      observedAt: 1,
    },
  ],
}

test('FR-009：运行时信息文本包含路径 / 版本 / 登录 / 额度 / 模型与告警', () => {
  const text = formatRuntimeInfo(INFO)
  assert.match(text, /codex：online/u)
  assert.match(text, /\/usr\/local\/bin\/codex/u)
  assert.match(text, /0\.140\.0/u)
  assert.match(text, /cli_login\/signed_in/u)
  assert.match(text, /5h 41%/u)
  assert.match(text, /gpt-5-codex/u)
  assert.match(text, /低于已验证范围/u, '版本告警必须出现在人工可读面')
  assert.match(text, /claude-code：offline/u)
  assert.match(text, /missing_binary/u, '离线原因必须写出来')
  assert.match(text, /额度口径/u)
})

test('T025：/orkest-runtimes 不调用模型，产物是 CommandResult 文本', async () => {
  const commands = defineDiagnosticCommands({
    runtimeInfo: async () => INFO,
    start: async () => { throw new Error('不应被调用') },
    workspace: '/tmp',
  })
  const runtimes = commands.find(command => command.name === 'orkest-runtimes')
  assert.ok(runtimes)
  const result = await runtimes.handler({})
  assert.equal(result.kind, 'success')
  assert.match(result.kind === 'success' ? result.text : '', /运行时 local/u)
})

test('T025：/orkest-exec 经服务起执行并只回受理回执（不承诺轮次终态）', async () => {
  const started: { executorId: string; prompt: string }[] = []
  const commands = defineDiagnosticCommands({
    runtimeInfo: async () => INFO,
    start: async (executorId, prompt) => {
      started.push({ executorId, prompt })
      return { sessionId: 'session-x', executionId: 'exec-y' }
    },
    workspace: '/tmp/ws',
  })
  const exec = commands.find(command => command.name === EXEC_COMMAND_NAME)
  assert.ok(exec)
  const result = await exec.handler({ rawInput: 'codex 你好，做个自我介绍' })
  assert.deepEqual(started, [{ executorId: 'codex', prompt: '你好，做个自我介绍' }])
  assert.equal(result.kind, 'success')
  const text = result.kind === 'success' ? result.text : ''
  assert.match(text, /sessionId=session-x/u)
  assert.match(text, /executionId=exec-y/u)
  assert.match(text, /轮次终态由事件给出/u, '不得承诺返回即一轮结束')
  assert.ok(!/完成|结束|答案/u.test(text.replace('轮次终态由事件给出', '')), '回执不得含终态措辞')
})

test('T025 负例：入参不完整时给用法，不猜 executorId', async () => {
  let called = false
  const commands = defineDiagnosticCommands({
    runtimeInfo: async () => INFO,
    start: async () => { called = true; return { sessionId: 's', executionId: 'e' } },
    workspace: '/tmp',
  })
  const exec = commands.find(command => command.name === EXEC_COMMAND_NAME)
  assert.ok(exec)
  for (const input of [undefined, '', 'codex', '   ']) {
    const result: DiagnosticResult = await exec.handler({ rawInput: input })
    assert.equal(result.kind, 'error')
    assert.match(result.kind === 'error' ? result.text : '', /用法|缺/u)
  }
  assert.equal(called, false)
})

test('T025 负例：服务拒绝时把结构化原因回给用户，不静默', async () => {
  const commands = defineDiagnosticCommands({
    runtimeInfo: async () => INFO,
    start: async () => { throw new Error('missing_binary：codex CLI 未找到') },
    workspace: '/tmp',
  })
  const exec = commands.find(command => command.name === EXEC_COMMAND_NAME)
  assert.ok(exec)
  const result = await exec.handler({ rawInput: 'codex 你好' })
  assert.equal(result.kind, 'error')
  assert.match(result.kind === 'error' ? result.text : '', /missing_binary/u)
})

test('T025：/orkest-exec 入参解析是纯函数（executorId 与 prompt 以第一个空格分界）', () => {
  assert.deepEqual(parseExecInput('codex 你好 世界'), { executorId: 'codex', prompt: '你好 世界' })
  assert.ok(parseExecInput('codex').error)
  assert.ok(parseExecInput('  ').error)
})
