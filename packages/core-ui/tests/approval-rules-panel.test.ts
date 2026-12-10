/**
 * F012 T013（`IR-005`、`AC-006`；文档检视 F012-DOC-010）—— 任务内的规则面板传 `taskId`：否则项目任务的面板列的是启动目录的规则，真正生效的看不到也撤销不了。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { policyApiOf } from '../src/client/data/api.ts'

test('policyApiOf：带 taskId 就传，不带发空对象', async () => {
  const seen: unknown[] = []
  const api = policyApiOf({ listApprovalRules: (async (input: unknown) => { seen.push(input); return [] }) as never })
  await api.listApprovalRules('tsk_1')
  await api.listApprovalRules()
  assert.deepEqual(seen, [{ taskId: 'tsk_1' }, {}])
})

test('面板按当前任务取规则', () => {
  const source = readFileSync(new URL('../src/client/views/task/approval-rules-panel.tsx', import.meta.url), 'utf8')
  assert.match(source, /policy\.listApprovalRules\(taskId\)/u)
})
