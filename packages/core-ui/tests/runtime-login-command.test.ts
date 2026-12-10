/**
 * F046 T002（spec FR-003）：登录命令拼装——codex `<路径> login --device-auth`、Claude Code `<路径> auth login`，
 * 路径取探测到的 `cliPath`、按 shell 单引号转义，取不到时用裸命令名；OpenCode 保持 `opencode auth login`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { loginCommandFor, loginCommandOf } from '../src/client/views/runtime/runtime-model.ts'

test('codex 与 Claude Code 用探测到的绝对路径', () => {
  assert.equal(loginCommandFor('codex', '/home/u/.nvm/versions/node/v26.13.1/bin/codex'), '/home/u/.nvm/versions/node/v26.13.1/bin/codex login --device-auth')
  assert.equal(loginCommandFor('claude-code', '/usr/local/bin/claude'), '/usr/local/bin/claude auth login')
})

test('取不到路径时用裸命令名', () => {
  assert.equal(loginCommandFor('codex'), 'codex login --device-auth')
  assert.equal(loginCommandFor('codex', ''), 'codex login --device-auth')
  assert.equal(loginCommandFor('claude-code', '   '), 'claude auth login')
})

test('路径含空格或 shell 特殊字符时整体单引号转义', () => {
  assert.equal(loginCommandFor('codex', '/opt/my tools/codex'), "'/opt/my tools/codex' login --device-auth")
  assert.equal(loginCommandFor('claude-code', "/opt/o'neil/claude"), "'/opt/o'\\''neil/claude' auth login")
  assert.equal(loginCommandFor('codex', '/x/$(rm -rf ~)/codex'), "'/x/$(rm -rf ~)/codex' login --device-auth")
  assert.equal(loginCommandFor('codex', '/x/a;b/codex'), "'/x/a;b/codex' login --device-auth")
})

test('路径含回车换行时不用它、退回裸命令名，写入终端的命令恒为单行（负例）', () => {
  assert.equal(loginCommandFor('codex', '/x/a\nb/codex'), 'codex login --device-auth')
  assert.equal(loginCommandFor('claude-code', '/x/a\rb/claude'), 'claude auth login')
})

test('OpenCode 保持终端登录命令现状，未知执行器不编', () => {
  assert.equal(loginCommandFor('opencode', '/usr/bin/opencode'), 'opencode auth login')
  assert.equal(loginCommandFor('zcode', '/usr/bin/zcode'), undefined)
  assert.equal(loginCommandOf('opencode'), 'opencode auth login')
  assert.equal(loginCommandOf('codex'), 'codex login --device-auth')
})
