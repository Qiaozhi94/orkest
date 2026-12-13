/** F040: a refreshed catalog supplies the depth choices shown in the approved picker. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComboOption } from '@qiaozhi/orkest-core-service/types'
import { pickerTreeOf } from '../src/client/views/combo-picker/combo-picker-model.ts'
import { pickerDepth, pickerOptions } from '../src/client/views/combo-picker/combo-picker-panel-data.ts'

function option(comboRef: string, effort?: string): ComboOption {
  return {
    comboRef, comboLabel: 'OpenCode · m1', executorId: 'opencode', model: 'm1', effortsRefreshable: true,
    ...(effort === undefined ? { defaultEffort: 'high' } : { effort }),
  }
}

test('F040 目录重读提供新增档位，原模型选项与回传标识保持一致', () => {
  const executor = [{ executorId: 'opencode', displayName: 'OpenCode' }]
  const known = [option('m1/default'), option('m1/high', 'high')]
  const contents = (combos: readonly ComboOption[]) => {
    const tree = pickerTreeOf(combos.map(combo => ({ id: combo.comboRef, combo })), executor)
    return pickerOptions(tree, executor, undefined).rows.flatMap(row =>
      'model' in row ? row.model.leaves.map(leaf => [leaf.id, pickerDepth(leaf)]) : [])
  }
  assert.deepEqual(contents(known), [['m1/default', '跟随 CLI（高）'], ['m1/high', '高']])
  assert.deepEqual(contents([...known, option('m1/xhigh', 'xhigh')]), [
    ['m1/default', '跟随 CLI（高）'], ['m1/high', '高'], ['m1/xhigh', '极高'],
  ])
})
