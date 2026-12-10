/**
 * F014 T006（spec FR-007 / NFR-002 / TR-002 / AC-006；design §5「Claude 额度读取」）——Claude 订阅额度只读读取器。
 *
 * 锁：
 * - 只认 `five_hour` / `seven_day`，`utilization`（0–100）→ `usedPercent`，`resets_at`（ISO）→ epoch ms；其余窗口与代号字段忽略；
 * - 七类失败各降级为不可读并给出用户可读原因；连接层错误（fetch 抛 TypeError）归「网络被拒」；
 * - 凭据只读：过期不发请求、不刷新、文件前后 sha256 不变；只请求额度端点一个 URL；
 * - 60 秒缓存、并发合流、`force` 穿透；`observedAt` 是实际读取的时刻（缓存命中时不变）；
 * - token 不进日志；源码不自建 dispatcher（代理由 dsh 进程级策略决定，T002）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CLAUDE_USAGE_URL, createClaudeQuotaReader, type QuotaFetch } from '../src/quota.ts'

const NOW = Date.parse('2026-10-31T10:00:00.000Z')
const TOKEN = 'sk-ant-oat01-SECRET-TOKEN-VALUE'
const USAGE = {
  five_hour: { utilization: 7, resets_at: '2026-10-31T13:30:00.361238+00:00' },
  seven_day: { utilization: 33, resets_at: '2026-10-31T14:00:00.361256+00:00' },
  extra_usage: { utilization: null, resets_at: null },
  seven_day_opus: null,
  iguana_necktie: { anything: 1 },
}

function credentialsDir(expiresAt = NOW + 3_600_000, token: string | undefined = TOKEN): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'f014-quota-'))
  writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { ...(token === undefined ? {} : { accessToken: token }), refreshToken: 'REFRESH', expiresAt } }))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface Recorder { readonly fetch: QuotaFetch; readonly calls: { url: string; auth: string | null }[] }
function recorder(reply: () => Response | Promise<Response>): Recorder {
  const calls: { url: string; auth: string | null }[] = []
  const fetch: QuotaFetch = async (url, init) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
    return reply()
  }
  return { fetch, calls }
}

test('成功：只取 five_hour / seven_day，换算为 5H / 7D 窗口（百分比原样、重置时刻 epoch ms），其余字段忽略', async () => {
  const c = credentialsDir()
  try {
    const r = recorder(() => jsonResponse(200, USAGE))
    const reader = createClaudeQuotaReader({ credentialsDir: c.dir, fetch: r.fetch, now: () => NOW })
    const result = await reader.read()
    assert.ok(result.ok)
    assert.deepEqual(result.windows, [
      { label: '5H', usedPercent: 7, resetsAt: Date.parse('2026-10-31T13:30:00.361Z') },
      { label: '7D', usedPercent: 33, resetsAt: Date.parse('2026-10-31T14:00:00.361Z') },
    ])
    assert.equal(result.observedAt, NOW)
    assert.deepEqual(r.calls, [{ url: CLAUDE_USAGE_URL, auth: `Bearer ${TOKEN}` }], '只请求额度端点一个 URL')
  } finally { c.cleanup() }
})

const FAILURES: readonly { name: string; reply: () => Response | Promise<Response>; failure: string; reason: RegExp }[] = [
  { name: '401', reply: () => jsonResponse(401, { type: 'error', error: { type: 'authentication_error', message: 'OAuth access token is invalid.' } }), failure: 'http_401', reason: /重新登录/ },
  { name: '403 forbidden（直连被拒，真实形态：外层 error，2026-11-02 实测）', reply: () => jsonResponse(403, { error: { type: 'forbidden', message: 'Request not allowed' } }), failure: 'network_rejected', reason: /不可达/u },
  { name: '403 forbidden（直连被拒）', reply: () => jsonResponse(403, { type: 'forbidden', message: 'Request not allowed' }), failure: 'network_rejected', reason: /代理/ },
  { name: '连接超时（fetch 抛 TypeError，T002 实测的直连形态）', reply: () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }) }) }, failure: 'network_rejected', reason: /代理/ },
  { name: '连接被拒', reply: () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) }) }, failure: 'network_rejected', reason: /代理/ },
  { name: '其它非 200', reply: () => jsonResponse(500, { error: 'boom' }), failure: 'http_other', reason: /HTTP 500/ },
  { name: '整体超时', reply: () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }, failure: 'timeout', reason: /没有响应/ },
  { name: '结构不符（缺窗口）', reply: () => jsonResponse(200, { five_hour: null, seven_day: { utilization: 'x' } }), failure: 'malformed', reason: /接口可能已变/ },
  { name: '结构不符（非 JSON）', reply: () => new Response('<html>', { status: 200 }), failure: 'malformed', reason: /接口可能已变/ },
]

for (const f of FAILURES) {
  test(`失败降级为不可读：${f.name} → ${f.failure}`, async () => {
    const c = credentialsDir()
    try {
      const reader = createClaudeQuotaReader({ credentialsDir: c.dir, fetch: recorder(f.reply).fetch, now: () => NOW })
      const result = await reader.read()
      assert.equal(result.ok, false)
      assert.ok(!result.ok)
      assert.equal(result.failure, f.failure)
      assert.match(result.reason, f.reason)
    } finally { c.cleanup() }
  })
}

test('凭据缺失 → token_missing，不发请求', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'f014-quota-empty-'))
  try {
    const r = recorder(() => jsonResponse(200, USAGE))
    const result = await createClaudeQuotaReader({ credentialsDir: dir, fetch: r.fetch, now: () => NOW }).read()
    assert.ok(!result.ok)
    assert.equal(result.failure, 'token_missing')
    assert.equal(r.calls.length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('token 过期 → token_expired，不发请求、不刷新，凭据文件前后 sha256 不变', async () => {
  const c = credentialsDir(NOW - 1)
  try {
    const file = join(c.dir, '.credentials.json')
    const before = createHash('sha256').update(readFileSync(file)).digest('hex')
    const r = recorder(() => jsonResponse(200, USAGE))
    const result = await createClaudeQuotaReader({ credentialsDir: c.dir, fetch: r.fetch, now: () => NOW }).read()
    assert.ok(!result.ok)
    assert.equal(result.failure, 'token_expired')
    assert.match(result.reason, /打开 Claude Code/)
    assert.equal(r.calls.length, 0, '过期不发请求，更不调刷新端点')
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), before, '凭据文件不被改写')
  } finally { c.cleanup() }
})

test('成功读取后凭据文件同样不变', async () => {
  const c = credentialsDir()
  try {
    const file = join(c.dir, '.credentials.json')
    const before = createHash('sha256').update(readFileSync(file)).digest('hex')
    await createClaudeQuotaReader({ credentialsDir: c.dir, fetch: recorder(() => jsonResponse(200, USAGE)).fetch, now: () => NOW }).read()
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), before)
  } finally { c.cleanup() }
})

test('60 秒缓存：缓存期内不再请求、observedAt 不变；过期后重读；force 穿透缓存', async () => {
  const c = credentialsDir()
  try {
    let now = NOW
    const r = recorder(() => jsonResponse(200, USAGE))
    const reader = createClaudeQuotaReader({ credentialsDir: c.dir, fetch: r.fetch, now: () => now })
    await reader.read()
    now += 59_000
    const cached = await reader.read()
    assert.equal(r.calls.length, 1)
    assert.equal(cached.observedAt, NOW, '缓存命中时报告的是那次实际读取的时刻')
    await reader.read({ force: true })
    assert.equal(r.calls.length, 2, 'force 穿透缓存')
    now += 61_000
    await reader.read()
    assert.equal(r.calls.length, 3, '超过 60 秒重读')
  } finally { c.cleanup() }
})

test('并发读取合流为一次请求；失败结论同样进缓存（不在 60 秒内反复打端点）', async () => {
  const c = credentialsDir()
  try {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const r = recorder(async () => { await gate; return jsonResponse(500, {}) })
    const reader = createClaudeQuotaReader({ credentialsDir: c.dir, fetch: r.fetch, now: () => NOW })
    const both = Promise.all([reader.read(), reader.read()])
    release()
    const [a, b] = await both
    assert.equal(r.calls.length, 1)
    assert.deepEqual(a, b)
    await reader.read()
    assert.equal(r.calls.length, 1, '失败结论同样缓存')
  } finally { c.cleanup() }
})

test('日志只有类别、耗时与窗口数，token 不进任何输出', async () => {
  const c = credentialsDir()
  try {
    const lines: string[] = []
    const reader = createClaudeQuotaReader({ credentialsDir: c.dir, fetch: recorder(() => jsonResponse(401, { error: { message: `bad ${TOKEN}` } })).fetch, now: () => NOW, log: l => lines.push(l) })
    const result = await reader.read()
    await createClaudeQuotaReader({ credentialsDir: c.dir, fetch: recorder(() => jsonResponse(200, USAGE)).fetch, now: () => NOW, log: l => lines.push(l) }).read()
    assert.equal(lines.length, 2)
    assert.match(lines[0] ?? '', /http_401/)
    assert.match(lines[1] ?? '', /ok .* 2 个窗口/)
    for (const text of [...lines, JSON.stringify(result)]) assert.ok(!text.includes(TOKEN) && !text.includes('REFRESH'), 'token / refresh token 不得出现')
  } finally { c.cleanup() }
})

test('源码不自建 dispatcher：代理由 dsh 的进程级策略决定（T002）', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'quota.ts'), 'utf8')
  for (const banned of ['dispatcher', 'ProxyAgent', 'EnvHttpProxyAgent', 'new Agent(', 'undici', 'refreshToken', 'writeFile']) {
    assert.ok(!source.includes(banned), `quota.ts 不得出现 ${banned}`)
  }
})

test('F014-CODE-005：缺一个窗口只不显示那一个（null / 重置时刻非法都算缺）；两个都缺才是结构不符', async () => {
  const ok = { utilization: 12, resets_at: '2026-11-02T10:00:00Z' }
  const { dir, cleanup } = credentialsDir()
  try {
    for (const body of [{ five_hour: null, seven_day: ok }, { five_hour: { utilization: 5, resets_at: null }, seven_day: ok }]) {
      const read = await createClaudeQuotaReader({ credentialsDir: dir, now: () => NOW, fetch: async () => jsonResponse(200, body) }).read()
      assert.ok(read.ok, JSON.stringify(read))
      assert.deepEqual(read.windows.map(w => w.usedPercent), [12])
    }
  } finally { cleanup() }
})
