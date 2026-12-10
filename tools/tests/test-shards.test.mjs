import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('../test-shards.mjs', import.meta.url))

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'at-shards-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'ordinary.test.mjs'), "import { test } from 'node:test'; test('ordinary case', () => {})\n")
  writeFileSync(join(cwd, 'exclusive.test.mjs'), "throw new Error('exclusive ran')\n")
  const { NODE_TEST_CONTEXT: _context, ORKEST_TEST_LANES: _lanes, ...env } = process.env
  return (shards, file) => spawnSync(process.execPath, [runner, '*.test.mjs'], {
    cwd, encoding: 'utf8', env: { ...env, ORKEST_TEST_SHARDS: shards, ORKEST_TEST_EXCLUDE_FILE: file, XDG_CACHE_HOME: cwd, TMPDIR: cwd },
  })
}

test('独立性能文件在单 worker 和分片模式下都留给独立阶段', t => {
  const run = fixture(t)
  for (const shards of ['1', '2']) {
    const result = run(shards, 'exclusive.test.mjs')
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /ordinary case/u)
    assert.doesNotMatch(result.stdout + result.stderr, /exclusive ran/u)
  }
})

test('独立性能文件改名后若 CI 排程未同步，测试集明确失败', t => {
  const run = fixture(t)
  const result = run('2', 'missing.test.mjs')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /必须匹配测试集/u)
})
