/**
 * F050-CODE-005（代码检视 Round 1）：额外账号经「改用终端」回到运行时页时，焦点标记里的执行器是 `agy-<id>`——要切到 agy 这一个 tab
 * （不是落回概览），重新检查仍只查该账号，降级 / 中断提示交给账号小节里那一行显示。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('F050-CODE-005：焦点标记按执行器家族落到 tab，重查与提示仍按原执行器 id', async () => {
  const { runtimeFocusOf } = await import('../src/client/views/runtime/runtime-model.ts')
  assert.deepEqual(runtimeFocusOf('agy-work'), { tab: 'agy', executorId: 'agy-work' })
  assert.deepEqual(runtimeFocusOf('agy'), { tab: 'agy', executorId: 'agy' })
  assert.deepEqual(runtimeFocusOf('codex'), { tab: 'codex', executorId: 'codex' })
})

test('F050-CODE-005：运行时页用家族 tab 落焦点，提示传给账号小节、账号行把它交给登录行', () => {
  const surface = readFileSync(new URL('../src/client/views/runtime/runtime-surface.tsx', import.meta.url), 'utf8')
  assert.match(surface, /runtimeFocusOf\(mark\.executorId\)/u)
  assert.match(surface, /setActive\(focus\.tab\)/u)
  assert.match(surface, /<AgyAccounts[^>]*loginNotice/u)
  const panel = readFileSync(new URL('../src/client/views/runtime/agy-accounts.tsx', import.meta.url), 'utf8')
  assert.match(panel, /<LoginTerminalLine[^>]*notice/u)
})
