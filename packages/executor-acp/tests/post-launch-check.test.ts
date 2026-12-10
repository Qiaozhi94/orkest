/**
 * F041（#50）—— 拉起后复核（`AcpLaunchPlan.postLaunchCheck`，协议层通用）：握手之后、建会话之前调用；返回原因即以 `protocol`
 * 结束（隔离失败），不建会话、回收进程。与 agent 身份核对（`checkAgentInfo` → `incompatible_version`）分开报。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openSession } from './support/harness.ts'
import { waitFor } from './support/fake-agent.ts'

test('复核不过：protocol（不是 incompatible_version）、不建会话、回收进程', async () => {
  const h = openSession({ checkAgentInfo: () => undefined, postLaunchCheck: () => '拉起前后补丁文件被改动' })
  const error = await h.until(e => e.kind === 'error') as { code: string; message: string }
  assert.equal(error.code, 'protocol')
  assert.match(error.message, /拉起前后补丁文件被改动/u)
  assert.equal(h.proc.requests('session/new').length, 0)
  await waitFor(() => h.proc.terminated > 0)
})

test('身份不符仍是 incompatible_version，且先于复核判（复核不被调用）', async () => {
  let checked = 0
  const h = openSession({ checkAgentInfo: () => 'agent 不对', postLaunchCheck: () => { checked += 1; return '不该走到' } })
  const error = await h.until(e => e.kind === 'error') as { code: string }
  assert.equal(error.code, 'incompatible_version')
  assert.equal(checked, 0)
})

test('复核通过：照常建会话', async () => {
  const h = openSession({ postLaunchCheck: () => undefined })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.equal(h.events.some(e => e.kind === 'error'), false)
})
