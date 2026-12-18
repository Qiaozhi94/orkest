/**
 * F056-CODE-025 回归测试：历史版本/差异不可引用提示精准触发（仅展开最新版不误报、只开差异必提示），及差异两端身份。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { diffEndpointsOf, hasHistoricalRevisionOpen, shouldShowQuoteBlockedNotice } from '../src/client/resources-model.ts'

test('F056-CODE-025：仅展开当前最新版不显示历史引用提示，展开历史版或变更差异时显示', () => {
  const artifacts = [
    {
      id: 'art_1',
      title: 'report.md',
      path: 'report.md',
      revisions: [
        { rev: 1, outputRefId: 'ref_1' },
        { rev: 2, outputRefId: 'ref_2' },
      ],
    },
  ] as never

  // 仅展开当前最新版 r2 → 不算历史版本
  assert.equal(hasHistoricalRevisionOpen(artifacts, new Set(['art_1@2'])), false)
  assert.equal(shouldShowQuoteBlockedNotice({ hasHistoricalRevision: false, openDiffCount: 0 }), false)

  // 展开历史版本 r1 → 必须提示不可引用
  assert.equal(hasHistoricalRevisionOpen(artifacts, new Set(['art_1@1'])), true)
  assert.equal(shouldShowQuoteBlockedNotice({ hasHistoricalRevision: true, openDiffCount: 0 }), true)

  // 仅打开变更差异（未展开任何 revision）→ 必须提示不可引用
  assert.equal(shouldShowQuoteBlockedNotice({ hasHistoricalRevision: false, openDiffCount: 1 }), true)
})

test('F056-CODE-025：变更差异两端身份同时标明基线快照与目标派工/执行，命中多版本产出时携带 r1/r2 两端 revision ID', () => {
  const ep = diffEndpointsOf({ dispatch_id: 'dsp_9', execution_id: 'ex_9', state: 'ok' }, 'Codex · 实现')
  assert.match(ep.base, /基线快照/u)
  assert.match(ep.target, /Codex · 实现/u)
  assert.match(ep.target, /ex_9/u)

  // 命中同一文件的多版本产出（r1 -> r2）时，明确携带 v1/v2 两端 ID
  const multiRev = diffEndpointsOf(
    { dispatch_id: 'dsp_v2', execution_id: 'ex_v2', state: 'ok' },
    'Claude · 实现',
    {
      path: 'report.md',
      revisions: [
        { rev: 1, dispatchId: 'dsp_v1', executionId: 'ex_v1', outputRefId: 'out_v1' },
        { rev: 2, dispatchId: 'dsp_v2', executionId: 'ex_v2', outputRefId: 'out_v2' },
      ],
    } as never,
  )
  assert.equal(multiRev.baseRev, 1)
  assert.equal(multiRev.targetRev, 2)
  assert.equal(multiRev.baseRevisionId, 'out_v1')
  assert.equal(multiRev.targetRevisionId, 'out_v2')
  assert.match(multiRev.base, /r1 \(out_v1\)/u)
  assert.match(multiRev.target, /r2 \(out_v2\)/u)
})
