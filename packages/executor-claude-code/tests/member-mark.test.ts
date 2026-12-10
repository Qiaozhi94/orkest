/**
 * F014 T014（design §5「pid 与内存读数」标记注入通道）——共享层经 `OpenSessionInput.env` 给的成员标记进拉起的进程环境；
 * 隔离项仍最后合并、调用方顶不掉（#14）。新起与续接（复活 / 接管带 resumeSessionId）两种都带。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { makeAdapter, makeRunner } from './support/harness.ts'

test('新起与续接：成员标记进进程 env；CLAUDE_CODE_HARBOR_KITE 仍为 0（调用方顶不掉）', async () => {
  const runner = makeRunner()
  const adapter = makeAdapter(runner)
  await adapter.open({ executionId: 'e1', workspace: '/tmp/w', prompt: 'x', env: { ORKEST_MEMBER_MARK: 'm1', CLAUDE_CODE_HARBOR_KITE: '1' } })
  await adapter.open({ executionId: 'e2', workspace: '/tmp/w', prompt: '', resumeSessionId: 'cli-1', env: { ORKEST_MEMBER_MARK: 'm2' } })
  const envs = runner.spawnSpecs.filter(s => s.argv.includes('stream-json')).map(s => s.env ?? {})
  assert.deepEqual(envs.map(e => e['ORKEST_MEMBER_MARK']), ['m1', 'm2'])
  for (const e of envs) assert.equal(e['CLAUDE_CODE_HARBOR_KITE'], '0', '隔离项最后合并')
})
