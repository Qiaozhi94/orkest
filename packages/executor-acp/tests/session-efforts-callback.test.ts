/**
 * F040 T009 / FR-005 / AC-006 —— 会话回执（`session/new` / `load` / `set_config_option` / `config_option_update`）里当前模型的
 * `thought_level` 可选值交给档案；同一模型同一列表只报一次；没有 thought_level 的模型不报。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openSession } from './support/harness.ts'
import { configOptions, waitFor } from './support/fake-agent.ts'

const withEfforts = (model: string, efforts: readonly string[]): unknown[] => [
  ...(configOptions('build', model) as { category?: string }[]).filter(o => o.category !== 'thought_level'),
  { id: 'effort', category: 'thought_level', type: 'select', currentValue: 'default', options: efforts.map(value => ({ value, name: value })) },
]

test('F040 T009：session/new 回执带 thought_level → 报一次；同样的配置更新不重复报；换模型再报', async () => {
  const seen: [string, readonly string[]][] = []
  const h = openSession({
    onSessionEfforts: (model, efforts) => { seen.push([model, efforts]) },
    configure: proc => { proc.handlers.set('session/new', () => ({ sessionId: 's', configOptions: withEfforts('a/m1', ['low', 'high', 'default']) })) },
  })
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  assert.deepEqual(seen, [['a/m1', ['low', 'high', 'default']]])
  h.proc.update({ sessionUpdate: 'config_option_update', configOptions: withEfforts('a/m1', ['low', 'high', 'default']) })
  h.proc.update({ sessionUpdate: 'config_option_update', configOptions: withEfforts('a/m2', ['max', 'default']) })
  await waitFor(() => seen.length === 2)
  assert.deepEqual(seen[1], ['a/m2', ['max', 'default']])
})
