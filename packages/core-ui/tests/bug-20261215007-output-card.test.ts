/**
 * BUG-20261215007：派工产出文件精简 diff 卡片与行数统计回归测试。
 * - 超过 3 个产出文件时默认仅展示前 3 行，其余归入展开按钮；
 * - 文件名 / 路径拆解清晰不重复，保留版本与 diffStat；
 * - 头部汇总 `+N / -M` 忽略二进制与无快照条目，不硬造 0；
 * - UI 源码不再包含独立「打开」按钮，全行可点击，且零硬编码色值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OutputRef } from '@qiaozhi/orkest-contracts'
import type { OutputDiffStat } from '@qiaozhi/orkest-core-service/types'

import {
  diffStatusGlyphOf,
  OUTPUT_PREVIEW_LIMIT,
  outputGroupSummaryOf,
  outputRowsOf,
  visibleOutputRowsOf,
} from '../src/client/views/output-row-model.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUTPUT_ROWS_SRC = readFileSync(join(HERE, '../src/client/views/output-rows.tsx'), 'utf8')

const makeOut = (id: string, title: string, sourcePath?: string, rev = 1): OutputRef => ({
  id,
  task_id: 't1',
  dispatch_id: 'D1',
  execution_id: 'E1',
  kind: 'artifact',
  target_ref: `artifact:art_${id}@${rev}`,
  title,
  ...(sourcePath === undefined ? {} : { source_path: sourcePath }),
  owner_capability: 'artifact',
  created_at: '2026-12-23T00:00:00.000Z',
})

test('outputRowsOf 关联 diffStat 并合理拆分主文件名与目录路径', () => {
  const stats: Record<string, OutputDiffStat> = {
    o1: { status: 'added', added: 120, deleted: 0 },
    o2: { status: 'modified', added: 18, deleted: 6 },
    o3: { status: 'added', added: 0, deleted: 0, binary: true },
  }
  const rows = outputRowsOf({
    outputs: [
      makeOut('o1', 'plan.md', 'docs/plan.md', 2),
      makeOut('o2', '核心路由重构', 'packages/core-ui/src/router.ts', 1),
      makeOut('o3', 'assets/icon.png', 'assets/icon.png', 1),
      makeOut('o4', 'notes.txt', undefined, 3),
    ],
    outputStats: stats,
  }, 'D1', 'available')

  assert.equal(rows.length, 4)
  assert.deepEqual([rows[0]?.fileName, rows[0]?.dirPath, rows[0]?.rev], ['plan.md', 'docs/', 2])
  assert.deepEqual(rows[0]?.diffStat, { status: 'added', added: 120, deleted: 0 })
  assert.deepEqual([rows[1]?.fileName, rows[1]?.dirPath], ['核心路由重构', 'packages/core-ui/src/router.ts'])
  assert.deepEqual([rows[2]?.fileName, rows[2]?.dirPath, rows[2]?.diffStat?.binary], ['icon.png', 'assets/', true])
  assert.deepEqual([rows[3]?.fileName, rows[3]?.dirPath, rows[3]?.diffStat], ['notes.txt', undefined, undefined])
})

test('outputGroupSummaryOf 汇总文本变更行数，忽略二进制与无快照文件', () => {
  const rows = outputRowsOf({
    outputs: [
      makeOut('o1', 'a.ts', 'src/a.ts'),
      makeOut('o2', 'b.ts', 'src/b.ts'),
      makeOut('o3', 'logo.png', 'assets/logo.png'),
      makeOut('o4', 'plain.md'),
    ],
    outputStats: {
      o1: { status: 'added', added: 85, deleted: 0 },
      o2: { status: 'modified', added: 15, deleted: 9 },
      o3: { status: 'added', added: 0, deleted: 0, binary: true },
    },
  }, 'D1', 'available')

  assert.deepEqual(outputGroupSummaryOf(rows), {
    count: 4,
    totalAdded: 100,
    totalDeleted: 9,
    hasDiffStats: true,
  })

  const noDiffRows = outputRowsOf({
    outputs: [makeOut('o3', 'logo.png', 'assets/logo.png'), makeOut('o4', 'plain.md')],
    outputStats: { o3: { status: 'added', added: 0, deleted: 0, binary: true } },
  }, 'D1', 'available')
  assert.deepEqual(outputGroupSummaryOf(noDiffRows), {
    count: 2,
    totalAdded: 0,
    totalDeleted: 0,
    hasDiffStats: false,
  })
})

test('超过 3 个产出文件时默认展示前 3 行，展开后显示全部', () => {
  assert.equal(OUTPUT_PREVIEW_LIMIT, 3)
  const rows = outputRowsOf({
    outputs: [
      makeOut('o1', '1.ts'),
      makeOut('o2', '2.ts'),
      makeOut('o3', '3.ts'),
      makeOut('o4', '4.ts'),
      makeOut('o5', '5.ts'),
    ],
  }, 'D1', 'available')

  const preview = visibleOutputRowsOf(rows, false)
  assert.equal(preview.visible.length, 3)
  assert.equal(preview.hiddenCount, 2)
  assert.deepEqual(preview.visible.map(r => r.id), ['o1', 'o2', 'o3'])

  const expanded = visibleOutputRowsOf(rows, true)
  assert.equal(expanded.visible.length, 5)
  assert.equal(expanded.hiddenCount, 0)

  const small = visibleOutputRowsOf(rows.slice(0, 3), false)
  assert.equal(small.visible.length, 3)
  assert.equal(small.hiddenCount, 0)
})

test('diffStatusGlyphOf 映射四类变更状态', () => {
  assert.equal(diffStatusGlyphOf('added'), 'A')
  assert.equal(diffStatusGlyphOf('modified'), 'M')
  assert.equal(diffStatusGlyphOf('deleted'), 'D')
  assert.equal(diffStatusGlyphOf('renamed'), 'R')
})

test('output-rows.tsx 取消独立打开按钮、整行可点、支持折叠与展开且零裸色值', () => {
  assert.doesNotMatch(OUTPUT_ROWS_SRC, />\s*打开\s*<\/Button>/u, '不再渲染独立右侧「打开」按钮')
  assert.match(OUTPUT_ROWS_SRC, /data-output-card-header=""/u, '具备可折叠卡片头部')
  assert.match(OUTPUT_ROWS_SRC, /data-output-expand=""/u, '超 3 行提供展开/收起按钮')
  assert.match(OUTPUT_ROWS_SRC, /data-output-open=""/u, '整行按钮保留 data-output-open 锚点')
  assert.match(OUTPUT_ROWS_SRC, /data-output-note=""/u, '能力不可用时保留就地说明')
  assert.doesNotMatch(OUTPUT_ROWS_SRC, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/u, '禁止出现硬编码色值')
})
