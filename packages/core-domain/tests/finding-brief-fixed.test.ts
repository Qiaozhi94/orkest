/**
 * F016-CODE-018（#35）：`finding_brief` 是固定角色——上下文范围的收窄去不掉它（与指令、协作元信息同）；整条移除只经确认路径的
 * `dropFindingBrief`（同一步清空派工上的字段，插件据此不写 sent）。否则提示词里没有 Finding、记录上 `finding_brief.ids` 仍在，
 * 插件照写「已发送」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assembleContext } from '../src/index.ts'
import type { AssemblyInput } from '../src/index.ts'

const input: AssemblyInput = {
  mode: 'implement', modeSource: 'user', session: { kind: 'new' },
  snapshot: { room_id: 'rom', task: { task_id: 'tsk' }, messages: [], dispatches: [] },
  dispatch: { dispatch_id: 'dsp_new', target_participant_id: 'p_new', finding_brief: true },
  override: { removed: [{ kind: 'finding_brief', id: 'dsp_new' }], expanded: false },
}

test('范围收窄带上 finding_brief 的 id：照样装配、渲染（不可去）', () => {
  const a = assembleContext(input)
  assert.deepEqual(a.refs.filter(r => r.role === 'finding_brief').map(r => [r.kind, r.id, r.delivery]), [['finding_brief', 'dsp_new', 'rendered']])
  assert.equal(a.failure, undefined)
})
