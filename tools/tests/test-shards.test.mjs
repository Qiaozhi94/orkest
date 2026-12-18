import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

test('真实冒烟按日用开关跳过分道和单个文件，普通用例照常跑', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'orkest-smoke-selection-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'handoff.test.mjs'), `
    import assert from 'node:assert/strict'
    import { test } from 'node:test'
    test('Codex half', () => assert.equal(process.env.ORKEST_SMOKE_ONLY_EXECUTOR, 'codex'))
  `)
  writeFileSync(join(cwd, 'zcode.test.mjs'), "throw new Error('disabled zcode file was imported')\n")
  writeFileSync(join(cwd, 'ordinary.test.mjs'), "import { test } from 'node:test'; test('ordinary case', () => {})\n")
  writeFileSync(join(cwd, 'lanes.json'), JSON.stringify({
    laneExecutors: { claude: 'claude-code', codex: 'codex' },
    lanes: {
      claude: [{ file: 'handoff.test.mjs', env: { ORKEST_SMOKE_ONLY_EXECUTOR: 'claude' } }],
      codex: [{ file: 'handoff.test.mjs', env: { ORKEST_SMOKE_ONLY_EXECUTOR: 'codex' } }],
      other: [{ file: 'zcode.test.mjs', executor: 'zcode' }],
    },
  }))
  const { NODE_TEST_CONTEXT: _context, ORKEST_TEST_EXCLUDE_FILE: _exclude, ...env } = process.env
  for (const shards of ['1', '2']) {
    const result = spawnSync(process.execPath, [runner, '*.test.mjs'], {
      cwd, encoding: 'utf8', env: {
        ...env, ORKEST_TEST_SHARDS: shards, ORKEST_TEST_LANES: 'lanes.json', ORKEST_SMOKE: '1',
        ORKEST_SMOKE_DISABLED_EXECUTORS: 'claude-code,zcode', XDG_CACHE_HOME: cwd, TMPDIR: cwd,
      },
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /handoff\.test\.mjs \[ORKEST_SMOKE_ONLY_EXECUTOR=claude\] · SKIP.*claude-code/u)
    assert.match(result.stdout, /zcode\.test\.mjs · SKIP.*zcode/u)
    assert.match(result.stdout, /Codex half/u)
    assert.match(result.stdout, /ordinary case/u)
  }
})

test('F056-CODE-033：视觉用例在单分片和多分片都使用全新的快照库', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'at-visual-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const callerHome = join(cwd, 'caller-home')
  mkdirSync(callerHome)
  mkdirSync(join(cwd, 'e2e'))
  const prime = `
    import { mkdirSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { test } from 'node:test'
    test('前序用例写入快照', () => {
      const snapshots = join(process.env.DSH_HOME, 'orkest', 'workspace-snapshots')
      mkdirSync(snapshots, { recursive: true })
      writeFileSync(join(snapshots, 'previous'), 'snapshot')
    })
  `
  writeFileSync(join(cwd, 'e2e/first.spec.ts'), prime)
  writeFileSync(join(cwd, 'e2e/second.spec.ts'), prime)
  writeFileSync(join(cwd, 'e2e/perf.spec.ts'), "import { test } from 'node:test'; test('独立性能用例', () => {})\n")
  writeFileSync(join(cwd, 'e2e/workbench-layout.spec.ts'), `
    import assert from 'node:assert/strict'
    import { existsSync } from 'node:fs'
    import { join } from 'node:path'
    import { test } from 'node:test'
    test('视觉用例快照库干净', () => {
      const snapshots = join(process.env.DSH_HOME, 'orkest', 'workspace-snapshots')
      assert.equal(existsSync(join(snapshots, 'previous')), false, '前序快照漏入视觉用例')
    })
  `)
  const { NODE_TEST_CONTEXT: _context, ORKEST_TEST_EXCLUDE_FILE: _exclude, ORKEST_TEST_LANES: _lanes, ...env } = process.env
  for (const [shards, exclude] of [['1', false], ['1', true], ['2', true]]) {
    const result = spawnSync(process.execPath, [runner, '--test-concurrency=1', 'e2e/*.spec.ts'], {
      cwd, encoding: 'utf8', env: {
        ...env, ORKEST_E2E: '1', DSH_HOME: callerHome, ORKEST_TEST_SHARDS: shards, XDG_CACHE_HOME: cwd, TMPDIR: cwd,
        ...(exclude ? { ORKEST_TEST_EXCLUDE_FILE: 'e2e/perf.spec.ts' } : {}),
      },
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /前序用例写入快照/u)
    assert.match(result.stdout, /视觉用例快照库干净/u)
    if (exclude) assert.doesNotMatch(result.stdout, /独立性能用例/u)
  }
})
