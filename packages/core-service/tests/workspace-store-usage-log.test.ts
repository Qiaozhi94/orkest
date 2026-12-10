/**
 * F015 T032：快照对象库占用日志（spec Q-001 落点：v0.1 不自动清理，占用记日志可查；AC-018）。
 *
 * - 宿主启动时记一条、此后每 50 次快照记一条；内容是各仓库目录大小与合计；
 * - 日志不含任何文件正文、文件名（只有仓库标识与字节数）；统计失败不抛错（不影响派工）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStoreUsageLog, USAGE_LOG_EVERY } from '../src/workspace-usage.ts'

test('启动记一条、每 50 次快照记一条；只有仓库标识与字节数，不含正文', async () => {
  const root = mkdtempSync(join(tmpdir(), 'f015-usage-'))
  mkdirSync(join(root, 'repoaaaaaaaaaaaa', 'objects', 'ab'), { recursive: true })
  writeFileSync(join(root, 'repoaaaaaaaaaaaa', 'objects', 'ab', 'cdef'), 'SECRET-CONTENT-12345')
  mkdirSync(join(root, 'repobbbbbbbbbbbb', 'objects'), { recursive: true })
  const lines: string[] = []
  const usage = createStoreUsageLog({ root, log: line => { lines.push(line) } })
  assert.equal(USAGE_LOG_EVERY, 50)
  await usage.start()
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /repoaaaaaaaaaaaa=20B/u)
  assert.match(lines[0]!, /合计 20B/u)
  for (let i = 0; i < 49; i++) usage.tick()
  await usage.idle()
  assert.equal(lines.length, 1, '不到 50 次不记')
  usage.tick()
  await usage.idle()
  assert.equal(lines.length, 2)
  assert.ok(lines.every(l => !l.includes('SECRET') && !l.includes('cdef')), '日志不含正文与文件名')
})

test('对象库根目录还不存在 / 读不出：记「0B」，不抛错', async () => {
  const lines: string[] = []
  const usage = createStoreUsageLog({ root: join(tmpdir(), 'f015-usage-none-xyz'), log: line => { lines.push(line) } })
  await usage.start()
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /合计 0B/u)
})
