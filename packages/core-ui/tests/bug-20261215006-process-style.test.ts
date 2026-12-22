/**
 * BUG-20261215006：执行过程重做为 Claude Code 过程样式 + 审批自动放行去重。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { ExecutionStreamItem } from '@qiaozhi/orkest-core-service/types'
import { dedupApprovalCall } from '../src/client/approval-card-model.ts'
import { buildProcessSteps, groupProcessSteps } from '../src/client/views/process-step-model.ts'

const j = (v: unknown): string => JSON.stringify(v)
const readView = (rel: string): string => readFileSync(new URL(`../src/client/views/${rel}`, import.meta.url), 'utf8')

test('BUG-20261215006：全执行器与 ACP 历史 File/命令串统一归一为 Claude Code 动作与紧凑参数', () => {
  const items: ExecutionStreamItem[] = [
    { kind: 'tool_use', callId: 'c1', name: 'grep -rln "已指派" docs/bugs/ | head -n 30', detailJson: '{}' },
    { kind: 'tool_result', callId: 'c1', status: 'completed', detailJson: j({ output: 'docs/bugs/BUG-1.md\ndocs/bugs/BUG-2.md' }) },
    { kind: 'tool_use', callId: 'c2', name: 'File packages/core-service/src/send.ts', detailJson: '{}' },
    { kind: 'tool_result', callId: 'c2', status: 'completed', detailJson: j({ text: 'line1\nline2\nline3' }) },
    { kind: 'tool_use', callId: 'c3', name: 'Read docs/bugs/README.md', detailJson: '{}' },
    { kind: 'tool_result', callId: 'c3', status: 'completed' },
    { kind: 'tool_use', callId: 'c4', name: 'Edit docs/bugs/README.md', detailJson: j({ old_string: 'a', new_string: 'b' }) },
    { kind: 'tool_result', callId: 'c4', status: 'completed' },
    { kind: 'tool_use', callId: 'c5', name: 'npm run check:features && npm run check:claims', detailJson: '{}' },
    { kind: 'tool_result', callId: 'c5', status: 'failed', detailJson: j({ stderr: 'check-claims failed: line 12' }) },
  ]
  const steps = buildProcessSteps(items)
  assert.deepEqual(steps.map(s => [s.verb, s.kind, s.status]), [
    ['Search', 'search', 'completed'],
    ['Read', 'read', 'completed'],
    ['Read', 'read', 'completed'],
    ['Edit', 'edit', 'completed'],
    ['Bash', 'command', 'failed'],
  ])
  assert.equal(steps[1]?.arg, 'src/send.ts')
  assert.equal(steps[3]?.arg, 'bugs/README.md')
  assert.match(steps[4]?.resultSummary ?? '', /check-claims failed/u)

  // 连续 2 条成功的 Read 自动收拢为一个只读组；Search、Edit、失败 Bash 保持独立步
  const entries = groupProcessSteps(steps)
  assert.equal(entries.length, 4)
  assert.equal(entries[1]?.type, 'group')
  if (entries[1]?.type === 'group') {
    assert.equal(entries[1].verb, 'Read')
    assert.equal(entries[1].steps.length, 2)
  }
})

test('BUG-20261215006：自动放行行消除命令与路径双重重复拼接，同时保留正常工具+参数格式', () => {
  assert.equal(
    dedupApprovalCall('grep -rln "x" docs/', 'grep -rln "x" docs/'),
    'grep -rln "x" docs/',
    '命令完全重复时只保留一次',
  )
  assert.equal(
    dedupApprovalCall('File docs/bugs/README.md', '/data/projects/orkest/docs/bugs/README.md'),
    'docs/bugs/README.md',
    'ACP File 相对路径 + 宿主机绝对路径重复时只保留相对路径',
  )
  assert.equal(
    dedupApprovalCall('Bash', 'install -m 644 README.md copy.md'),
    'Bash install -m 644 README.md copy.md',
    '标准工具名 + 参数保持原格式不变',
  )
})

test('BUG-20261215006：ProcessDetails 与 MemberProcess 共用 Claude Code 步骤列表，多条自动放行收进审计折叠区', () => {
  const processView = readView('process-view.tsx')
  const memberProcess = readView('task/member-process.tsx')
  const stepList = readView('process-step-list.tsx')
  const approvalCard = readView('approval-card.tsx')
  assert.match(processView, /ProcessStepList/u)
  assert.match(processView, /ApprovalAuditSection/u)
  assert.match(memberProcess, /ProcessStepList/u)
  assert.match(memberProcess, /ApprovalAuditSection/u)
  assert.match(stepList, /data-approval-audit/u)
  assert.match(approvalCard, /dedupApprovalCall\(/u)
})
