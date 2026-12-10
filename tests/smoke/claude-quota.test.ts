/**
 * F014 T028（AC-006；静默失效 #9）——真实凭据读 Claude 额度：只读、不刷新。
 *
 * 运行：`ORKEST_SMOKE=1 node --test tests/smoke/claude-quota.test.ts`
 * 走 dsh 启动器同款的进程级代理策略（`installProxyFromEnvironment`，导出的 `HTTPS_PROXY` 等）。读不到额度（比如这台机器确实不通）不算失败——断言归类正确且凭据字节不变；
 * 读到则断言两窗口的形状。不发任何模型请求、不耗额度。
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createClaudeQuotaReader } from '../../packages/executor-claude-code/src/quota.ts'
import { realClaudeSkip } from '../../e2e/support/real-claude.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'

const SKIP = realClaudeSkip('claude-code') ?? (!SMOKE_ENABLED ? SMOKE_DISABLED_REASON : undefined)

const PNPM = join(import.meta.dirname, '..', '..', 'node_modules', '.pnpm')

async function installHostProxy(): Promise<(() => Promise<void>) | undefined> {
  const dir = existsSync(PNPM) ? readdirSync(PNPM).find(d => d.startsWith('@deepseek-ai+dsh-http-proxy@')) : undefined
  if (dir === undefined) return undefined
  const lib = join(PNPM, dir, 'node_modules', '@deepseek-ai', 'dsh-http-proxy', 'lib', 'index.js')
  const { installProxyFromEnvironment } = await import(pathToFileURL(lib).href) as { installProxyFromEnvironment: (env: { get(name: string): { readonly value: string } | undefined }, report: (m: string) => void) => Promise<() => Promise<void>> }
  return installProxyFromEnvironment({ get: name => { const value = process.env[name]; return value === undefined || value === '' ? undefined : { value } } }, () => undefined)
}

const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

test('AC-006：真实凭据读额度——只读、凭据字节不变；日志没有 token；结论归类', { timeout: 60_000 }, async (t) => {
  if (SKIP !== undefined) return t.skip(SKIP)
  const dir = process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
  const file = join(dir, '.credentials.json')
  if (!existsSync(file)) return t.skip('本机没有 Claude 凭据文件（跳过，不计为通过）')
  const dispose = await installHostProxy()
  t.after(() => dispose?.())
  const before = sha(file)
  const token = (JSON.parse(readFileSync(file, 'utf8')) as { claudeAiOauth?: { accessToken?: string } }).claudeAiOauth?.accessToken ?? ''
  const lines: string[] = []
  const reader = createClaudeQuotaReader({ log: l => { lines.push(l) } })
  const first = await reader.read()
  const forced = await reader.read({ force: true })
  assert.equal(sha(file), before, '凭据文件字节不变（#9：不刷新、不改写）')
  assert.notEqual(first.observedAt, undefined)
  if (first.ok) {
    assert.deepEqual(first.windows.map(w => w.label).sort(), ['5H', '7D'])
    for (const w of first.windows) {
      assert.ok(typeof w.usedPercent === 'number' && w.usedPercent >= 0 && w.usedPercent <= 100)
      assert.ok(typeof w.resetsAt === 'number')
    }
  } else {
    t.diagnostic(`读不到额度：${first.failure} · ${first.reason}`)
    assert.ok(['token_missing', 'token_expired', 'http_401', 'network_rejected', 'http_other', 'timeout', 'malformed'].includes(first.failure))
    assert.ok(first.reason.length > 0)
  }
  assert.ok(forced.observedAt >= first.observedAt, 'force 重新读')
  assert.equal(lines.some(l => token !== '' && l.includes(token)), false, 'token 不进日志')
})
