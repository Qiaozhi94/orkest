/**
 * BUG-20261017006：独立会话（解析不到有效任务）没有进行中的行为组合时，默认行为是「讨论」；任务会话仍是「实现」。
 * send 与预览 / 投影共用同一个判定（`defaultBehaviorFor`）；独立会话转成任务后按任务会话判（只经 effectiveTaskOf，静默失效 #38）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { defaultBehaviorFor } from '../src/behavior-source.ts'
import { defaultModeFor } from '../src/send.ts'

const reader = (rooms: readonly { room_id: string; task_id?: string }[]) => ({
  store: { list: (kind: string) => (kind === 'rooms' ? rooms : []) },
}) as never

test('独立会话缺省讨论；任务会话缺省实现；转成任务后随之变', () => {
  const solo = { room_id: 'r-solo' }
  assert.equal(defaultBehaviorFor(reader([{ room_id: 'r-solo' }]), solo), 'discuss')
  assert.equal(defaultBehaviorFor(reader([{ room_id: 'r-solo', task_id: 't-1' }]), solo), 'implement', '转成任务后按任务会话')
  assert.equal(defaultModeFor(reader([{ room_id: 'r-solo' }]), solo as never), 'discuss', 'send 与投影同一判定')
})
