/**
 * BUG-20261217002：agy 额度采集（`agy usage --json`）——解析、私有 HOME 隔离、降级边界。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FakeAgyRunner, load } from './support/fake-agy.ts'
import type { ProfileModule } from './support/agy-api.ts'

const REAL_USAGE_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t84%\t2026-12-22T04:36:58Z\n',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8419069647789001, reset_time: '2026-12-22T04:36:58Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.8560971617698669, reset_time: '2026-12-16T18:08:47Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9747776985168457, reset_time: '2026-12-22T15:39:04Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
          ],
        },
      ],
    },
  },
})

const temp = (tag: string): string => mkdtempSync(join(tmpdir(), `bug1217002-${tag}-`))

function privateDir(): { profileDir: string; home: string } {
  const profileDir = temp('prof')
  const home = join(profileDir, 'orkest', 'agy-home')
  const gemini = join(home, '.gemini')
  mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true })
  chmodSync(home, 0o700)
  chmodSync(gemini, 0o700)
  return { profileDir, home }
}

test('parseAgyUsage：按真实 agy usage --json 换算已用百分比、排序 5h 在前并过滤 1970 哨兵重置时间', async () => {
  const { parseAgyUsage } = await load<{ parseAgyUsage: (text: string) => unknown }>('usage.ts', 'BUG-20261217002', ['parseAgyUsage'])
  const windows = parseAgyUsage(REAL_USAGE_JSON)
  assert.deepEqual(windows, [
    { label: 'Gemini · 5h', usedPercent: 14, resetsAt: Date.parse('2026-12-16T18:08:47Z') },
    { label: 'Gemini · weekly(7d)', usedPercent: 16, resetsAt: Date.parse('2026-12-22T04:36:58Z') },
    { label: 'Claude/GPT · 5h', usedPercent: 0 },
    { label: 'Claude/GPT · weekly(7d)', usedPercent: 3, resetsAt: Date.parse('2026-12-22T15:39:04Z') },
  ])
})

test('AgyProfile：在线时经 runner.run 在私有 HOME 下调用 agy usage --json 并写入 rateLimits 与 rate_limits=true', async () => {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'BUG-20261217002', ['agyProfile'])
  const { profileDir, home } = privateDir()
  const userHome = temp('user')
  const runner = new FakeAgyRunner()
  const origRun = runner.run.bind(runner)
  runner.run = async spec => {
    const res = await origRun(spec)
    if (spec.argv.includes('usage')) return { code: 0, lines: [REAL_USAGE_JSON], stderr: '', timedOut: false, truncated: false }
    return res
  }
  const profile = agyProfile({ runner, profileDir, userHome, now: () => 1_700_000_000_000 })
  const probe = await profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  assert.equal(probe.capabilities.rate_limits, true, '读到额度时 rate_limits 探测为 true')
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.rateLimitsUnavailable, undefined)
  assert.equal(info.rateLimitsObservedAt, 1_700_000_000_000)
  assert.deepEqual(info.rateLimits?.map(w => [w.label, w.usedPercent]), [
    ['Gemini · 5h', 14],
    ['Gemini · weekly(7d)', 16],
    ['Claude/GPT · 5h', 0],
    ['Claude/GPT · weekly(7d)', 3],
  ])
  const usageCall = runner.runs.find(r => r.argv.includes('usage'))
  assert.ok(usageCall !== undefined, '应经 runner.run 调用 agy usage --json')
  assert.deepEqual(usageCall.argv.slice(1), ['usage', '--json'])
  assert.equal(usageCall.cwd, home)
  assert.equal(usageCall.env?.['HOME'], home, '必须按账号私有 HOME 隔离')
  assert.deepEqual(readdirSync(userHome), [], '不触碰用户家目录')
})

test('AgyProfile：旧版 agy 不支持 usage 子命令时仍在线，降级为 rateLimitsUnavailable 与 rate_limits=false', async () => {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'BUG-20261217002', ['agyProfile'])
  const { profileDir } = privateDir()
  const runner = new FakeAgyRunner()
  const origRun = runner.run.bind(runner)
  runner.run = async spec => {
    const res = await origRun(spec)
    if (spec.argv.includes('usage')) return { code: 2, lines: [], stderr: 'unknown command "usage" for "agy"', timedOut: false, truncated: false }
    return res
  }
  const profile = agyProfile({ runner, profileDir, userHome: temp('user') })
  const probe = await profile.probe()
  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.rate_limits, false)
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.rateLimits, undefined)
  assert.equal(info.rateLimitsUnavailable, 'agy 不提供额度')
})

test('AgyProfile：agy usage 超时 / 瞬态失败时仍在线，额度降级为未知并写明原因，不虚构 0%', async () => {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'BUG-20261217002', ['agyProfile'])
  const { profileDir } = privateDir()
  const runner = new FakeAgyRunner()
  const origRun = runner.run.bind(runner)
  runner.run = async spec => {
    const res = await origRun(spec)
    if (spec.argv.includes('usage')) return { code: null, lines: [], stderr: '', timedOut: true, truncated: false }
    return res
  }
  const profile = agyProfile({ runner, profileDir, userHome: temp('user') })
  const probe = await profile.probe()
  assert.equal(probe.state, 'online')
  assert.equal(probe.capabilities.rate_limits, false)
  const info = await profile.runtimeInfo(probe)
  assert.equal(info.rateLimits, undefined)
  assert.equal(info.rateLimitsUnavailable, undefined)
  assert.match(info.rateLimitsNote ?? '', /超时/u)
})

test('AgyProfile：离线（未登录）时不调用 agy usage', async () => {
  const { agyProfile } = await load<ProfileModule>('profile.ts', 'BUG-20261217002', ['agyProfile'])
  const { profileDir } = privateDir()
  const runner = new FakeAgyRunner()
  runner.auth = 'not_signed_in'
  const profile = agyProfile({ runner, profileDir, userHome: temp('user') })
  const probe = await profile.probe()
  assert.equal(probe.state, 'offline')
  assert.equal(runner.runs.some(r => r.argv.includes('usage')), false)
})
