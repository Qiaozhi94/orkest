/**
 * F004 T010：系统里只有一条上下文规则实现点（spec FR-008、AC-009）。
 *
 * F003 的过渡规则 `buildDispatchContext` 已删除；交付与预览都只经 core-domain 的 `assembleContext`，服务层只在
 * `delivery-context.ts` 调用它。旧规则里仍然成立的分支逐条保留在装配器里（见下方「保留语义」用例）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import * as domain from '../src/index.ts'
import { assembleContext } from '../src/index.ts'

const PACKAGES = new URL('../../', import.meta.url).pathname

function sources(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  for (const pkg of readdirSync(PACKAGES)) {
    const walk = (dir: string): void => {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) out.push({ file: p.slice(PACKAGES.length), text: readFileSync(p, 'utf8') })
      }
    }
    walk(join(PACKAGES, pkg, 'src'))
  }
  return out
}

test('F003 的过渡规则已删除：core-domain 不再导出 buildDispatchContext，任何包的源码里都没有它', () => {
  assert.equal('buildDispatchContext' in domain, false)
  assert.equal('ContextRuleError' in domain, false)
  assert.deepEqual(sources().filter(s => s.text.includes('buildDispatchContext')).map(s => s.file), [])
})

test('服务层唯一调用点：core-domain 之外只有 delivery-context.ts 引用 assembleContext（含别名导入，F004-CODE-013）', () => {
  // 按标识符查而不是按「assembleContext(」字面：`import { assembleContext as build }` 这类别名同样算引用。
  const users = sources().filter(s => !s.file.startsWith('core-domain/') && /\bassembleContext\b/.test(s.text)).map(s => s.file)
  assert.deepEqual(users, ['core-service/src/delivery-context.ts'])
})

test('保留语义：有 source_message_id 但触发消息读不到 → 显式失败（不把全部消息当「此前」给出去）；没有触发消息的派工不受影响', () => {
  const base = {
    mode: 'plan', modeSource: 'user', session: { kind: 'new' },
    snapshot: { room_id: 'rom_1', messages: [{ message_id: 'msg_1', seq: 1 }], dispatches: [] },
  } as const
  const corrupt = assembleContext({ ...base, dispatch: { dispatch_id: 'dsp_1', target_participant_id: 'par_a', source_message_id: 'msg_gone' } })
  assert.deepEqual(corrupt.missing, [{ role: 'instruction', reason: 'no_candidate', required: true, id: 'msg_gone' }])
  assert.equal(corrupt.failure, 'missing_source')
  const recommended = assembleContext({ ...base, dispatch: { dispatch_id: 'dsp_1', target_participant_id: 'par_a' } })
  assert.equal(recommended.failure, undefined)
})
