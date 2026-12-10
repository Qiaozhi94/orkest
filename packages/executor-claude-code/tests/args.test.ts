/**
 * T022 补充 — `extraArgs` 逃生口（验收探针用 `--restricted` 强制露出审批路径）。
 *
 * 纪律：逃生口**只追加**在必需 flag 之后，绝不能顶掉或替换审批启用路径——
 * 否则「缺 --permission-prompt-tool stdio 会静默自动拒绝」这条 E-03 教训会被绕过。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { REQUIRED_CLAUDE_FLAGS, REQUIRED_PERMISSION_FLAGS, buildClaudeArgs, containsSequence, hasApprovalSurface } from '../src/args.ts'

test('T020：必需 flag 始终在前，extraArgs 只追加在尾部', () => {
  const args = buildClaudeArgs({ extraArgs: ['--restricted'] })
  assert.equal(containsSequence(args, REQUIRED_CLAUDE_FLAGS), true)
  assert.equal(containsSequence(args, REQUIRED_PERMISSION_FLAGS), true)
  assert.equal(args.at(-1), '--restricted')
  assert.equal(hasApprovalSurface(args), true, '逃生口不得让审批启用路径消失')
})

test('T020：extraArgs 不改变「未给就不出现」的三项', () => {
  const args = buildClaudeArgs({ extraArgs: ['--restricted'] })
  for (const flag of ['--model', '--effort', '--resume']) {
    assert.ok(!args.includes(flag), `${flag} 没有来源时不得出现`)
  }
})

test('T020 负例：审批启用路径的判定读的是完整 argv（缺一段即 false）', () => {
  const full = buildClaudeArgs()
  const broken = full.filter(token => token !== 'stdio')
  assert.equal(hasApprovalSurface(broken), false, '缺 stdio 必须判 false（E-03 的静默失效）')
})
