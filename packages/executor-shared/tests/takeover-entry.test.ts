/**
 * T012 / FR-006 — 三层接管入口中的人工层：`/orkest-takeover <sessionId>`。
 *
 * 要锁住的三件事（spec FR-006 的第二个 scenario）：
 * 1. 命令**不调用模型**——它的产物是一个 `CommandResult`，不是发给模型的 prompt；
 * 2. 目标会话**不必是当前会话**；
 * 3. 失败必须以可读原因回给用户，而不是静默。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  TAKEOVER_COMMAND_NAME,
  defineTakeoverCommand,
  parseTakeoverInput,
  registerTakeoverCommand,
} from '../src/command.ts'
import type { CommandDefinitionLike } from '../src/command.ts'

/** 假 commands 服务：记录注册的定义。 */
function fakeCommands(): { definitions: CommandDefinitionLike[]; register(d: CommandDefinitionLike): () => void; disposed: boolean } {
  const state = { definitions: [] as CommandDefinitionLike[], disposed: false }
  return {
    definitions: state.definitions,
    register(definition) {
      state.definitions.push(definition)
      return () => { state.disposed = true }
    },
    get disposed() { return state.disposed },
  }
}

test('FR-006：命令名合法（小写、无前导斜杠），且注册返回注销函数', () => {
  const commands = fakeCommands()
  const dispose = registerTakeoverCommand(commands, { takeover: async () => {} })
  assert.equal(commands.definitions.length, 1)
  const definition = commands.definitions[0]
  assert.ok(definition)
  assert.equal(definition.name, TAKEOVER_COMMAND_NAME)
  assert.match(definition.name, /^[a-z][a-z0-9_-]*$/u, 'dsh 的命令名校验规则')
  assert.ok(!definition.name.startsWith('/'), '注册名不带斜杠')
  dispose()
  assert.equal(commands.disposed, true)
})

test('FR-006：handler 不调用模型，产物是 CommandResult；目标会话不必是当前会话', async () => {
  const calls: string[] = []
  const definition = defineTakeoverCommand({ takeover: async sessionId => { calls.push(sessionId) } })
  const result = await definition.handler({ rawInput: 'session-other', agent: { id: 'session-current' } })
  assert.deepEqual(calls, ['session-other'], '必须接管参数里的会话，而不是当前会话')
  assert.equal(result.kind, 'success')
  assert.match(result.kind === 'success' ? result.text : '', /session-other/u)
  assert.ok(!('prompt' in result), '不得产出任何发给模型的内容')
})

test('FR-006：不带参数时以当前会话为缺省目标', async () => {
  const calls: string[] = []
  const definition = defineTakeoverCommand({ takeover: async sessionId => { calls.push(sessionId) } })
  const result = await definition.handler({ rawInput: '   ', agent: { id: 'session-current' } })
  assert.deepEqual(calls, ['session-current'])
  assert.equal(result.kind, 'success')
})

test('FR-006 负例：既没有参数也没有当前会话时给出用法，而不是猜一个目标', async () => {
  let called = false
  const definition = defineTakeoverCommand({ takeover: async () => { called = true } })
  const result = await definition.handler({ rawInput: '' })
  assert.equal(result.kind, 'error')
  assert.match(result.kind === 'error' ? result.text : '', /用法/u)
  assert.equal(called, false, '没有目标就不得调用接管')
})

test('FR-006 负例：接管失败时以可读原因回给用户，不静默', async () => {
  const definition = defineTakeoverCommand({
    takeover: async () => { throw new Error('写所有权已被另一个进程持有') },
  })
  const result = await definition.handler({ rawInput: 'session-x' })
  assert.equal(result.kind, 'error')
  assert.match(result.kind === 'error' ? result.text : '', /写所有权已被另一个进程持有/u)
})

test('FR-006：缺省目标解析是纯函数，空白与缺省都可判定', () => {
  assert.deepEqual(parseTakeoverInput(' s1 ', 'cur'), { sessionId: 's1' })
  assert.deepEqual(parseTakeoverInput(undefined, 'cur'), { sessionId: 'cur' })
  assert.ok(parseTakeoverInput(undefined, undefined).error)
})
