/**
 * F014 T024（spec FR-005 / AC-004）：全站引用能力位置灰原因之处取自同一事实、逐字一致——输入框停止键、成员卡审批说明、引导追加被拒的提示与运行时能力位表；
 * 「执行器不支持」不写成「后续版本开放」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { capabilityReasonOf, unsupportedCopyOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { approvalsNoteOf, inflightWhy } from '../src/client/inflight-model.ts'
import { GREYOUT_COPY } from '../src/client/copy.ts'

const REASONS = { stop: '上游运行时不支持中断当前轮（F008 探针 Q3）', steer_followup: '运行时拒绝运行中追加', approvals_active: '本机放行了全部工具（F007 探针）' }
const zcode: ExecutorStatus = { executorId: 'zcode', displayName: 'zcode', online: true, capabilities: { stop: false, steer_followup: false, approvals: true, approvals_active: false }, capabilityReasons: REASONS }

test('停止键的置灰说明 = 能力位表的原因（过滤内部编号后逐字）', () => {
  const why = inflightWhy({ cap: 'stop', executor: zcode, executorId: 'zcode', executorsLoaded: true } as never)
  assert.equal(why, `zcode 不支持停止：${capabilityReasonOf(REASONS, 'stop')}`)
  assert.equal(capabilityReasonOf(REASONS, 'stop'), '上游运行时不支持中断当前轮')
  assert.doesNotMatch(why ?? '', /后续版本开放/u)
})

test('审批说明用同一原因', () => {
  assert.equal(approvalsNoteOf(zcode), `本机不经审批：${capabilityReasonOf(REASONS, 'approvals_active')}`)
})

test('引导被拒的句子（Core 写）与浏览器的 GREYOUT_COPY 同一函数、逐字一致', () => {
  assert.equal(unsupportedCopyOf('zcode', REASONS, 'steer_followup'), GREYOUT_COPY.unsupported(zcode, 'steer_followup'))
  assert.equal(unsupportedCopyOf('zcode', REASONS, 'steer_followup'), 'zcode 不支持引导追加：运行时拒绝运行中追加')
})
