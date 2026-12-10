/**
 * BUG-20261021001 —— OpenCode 1.x 的 `agent list` 输出大、读端一时跟不上时，上游退出前不等管道写完、尾部丢失
 * （1.18.35 实测 372 KB → 41 KB）。解析不出即视为读不全、重读（上限 AGENT_LIST_ATTEMPTS）；重读用尽仍 fail closed；
 * 超时 / 非零退出 / runner 报截断不重读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { ExecutorServiceError } from '@qiaozhi/orkest-contracts'

import { AGENT_LIST_ATTEMPTS, OpencodeProfile } from '../src/index.ts'
import { FakeRunner, fixture } from './support/fake-runner.ts'

const full = (injected: boolean): string[] => fixture(injected ? 'agent-list-pure-injected.txt' : 'agent-list-pure-base.txt').split('\n')
/** 照实测形态在中途截断：最后一段 JSON 停在字符串里。 */
const cut = (lines: readonly string[]): string[] => { const text = lines.join('\n'); return text.slice(0, Math.floor(text.length * 0.6)).replace(/"[^"]*$/u, '"permis').split('\n') }
const listCalls = (runner: FakeRunner): number => runner.runs.filter(r => r.argv.includes('agent')).length

test('BUG-20261021001：第一次读到的输出被截断 → 重读一次拿到完整规则表，照常拉起', async () => {
  const runner = new FakeRunner()
  const seen = new Map<string, number>()
  runner.agentList = call => {
    const injected = call.env?.['OPENCODE_CONFIG_CONTENT'] !== undefined
    const key = String(injected); const n = (seen.get(key) ?? 0) + 1; seen.set(key, n)
    return { code: 0, lines: n === 1 ? cut(full(injected)) : full(injected), stderr: '', timedOut: false, truncated: false }
  }
  const plan = await new OpencodeProfile({ runner, home: '/nonexistent-home' }).prepareLaunch({ workspace: '/w' })
  await plan.approvalGate
  assert.equal(listCalls(runner), 4, '基础列表与带注入列表各重读一次')
})

test('BUG-20261021001：每次都被截断 → 读满上限后 fail closed，原因写明连读几次都不完整', async () => {
  const runner = new FakeRunner()
  runner.agentList = call => ({ code: 0, lines: cut(full(call.env?.['OPENCODE_CONFIG_CONTENT'] !== undefined)), stderr: '', timedOut: false, truncated: false })
  await assert.rejects(new OpencodeProfile({ runner, home: '/nonexistent-home' }).prepareLaunch({ workspace: '/w' }), (error: unknown) => {
    assert.ok(error instanceof ExecutorServiceError)
    assert.equal(error.code, 'protocol')
    assert.match(error.message, new RegExp(`无法取得 OpenCode 的生效权限规则，拒绝拉起成员：.*不是合法 JSON.*连读 ${String(AGENT_LIST_ATTEMPTS)} 次都不完整`, 'u'))
    return true
  })
  assert.equal(listCalls(runner), AGENT_LIST_ATTEMPTS)
})

test('BUG-20261021001：非零退出不重读（不是读不全，是命令失败）', async () => {
  const runner = new FakeRunner()
  runner.agentList = () => ({ code: 1, lines: [], stderr: 'boom', timedOut: false, truncated: false })
  await assert.rejects(new OpencodeProfile({ runner, home: '/nonexistent-home' }).prepareLaunch({ workspace: '/w' }), /以退出码 1 结束/u)
  assert.equal(listCalls(runner), 1)
})
