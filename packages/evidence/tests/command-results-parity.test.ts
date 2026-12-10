/**
 * F016-CODE-079 — 两份命令结果枚举同步。
 *
 * 插件按自己的 `COMMAND_RESULTS` 落核对记录、并作为 `detail[].result` 报给 Core `recordOutcome`；Core 按 core-domain 的
 * `COMMAND_OUTCOME_RESULTS` 校验并落 `node_outcome.detail`。两份手工各维护一份（插件不得 value-import Core，#5）：一方加值而另一方
 * 没跟上时 Core 只能丢弃 detail，返工指令退回命令清单。这里锁住两份相等。core-domain 是无 `apply` 的库包，测试按相对路径读它。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COMMAND_OUTCOME_RESULTS } from '../../core-domain/src/behavior-combo.ts'
import { COMMAND_RESULTS } from '../src/schema.ts'

test('F016-CODE-079：evidence COMMAND_RESULTS 与 core-domain COMMAND_OUTCOME_RESULTS 相等', () => {
  assert.deepEqual([...COMMAND_RESULTS].sort(), [...COMMAND_OUTCOME_RESULTS].sort())
})
