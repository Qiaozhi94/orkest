/**
 * F056-CODE-024 回归测试：Evidence 概览最高严重度（中文阻断/主要/次要/提示与英文）及慢响应防回滚守卫。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSummaryRequestGuard, highestSeverityOf, openFindingsOf } from '../src/client/acceptance-summary-model.ts'

test('F056-CODE-024：四级中文严重度与英文枚举均可正确计算最高严重度，关闭后自动降级', () => {
  const all = [
    { id: 'f1', severity: '提示', state: 'open', body: 'i' },
    { id: 'f2', severity: '次要', state: 'open', body: 'mi' },
    { id: 'f3', severity: '主要', state: 'open', body: 'ma' },
    { id: 'f4', severity: '阻断', state: 'open', body: 'bl' },
  ]
  assert.equal(highestSeverityOf(all), '阻断')
  // 关闭阻断后最高变为主要
  const viewAfterClose = {
    findings: [{ items: [all[0]!, all[1]!, all[2]!, { ...all[3]!, state: 'resolved' }] }],
  } as never
  const open = openFindingsOf(viewAfterClose)
  assert.equal(open.length, 3)
  assert.equal(highestSeverityOf(open), '主要')
  assert.equal(highestSeverityOf([{ severity: '次要' }, { severity: '提示' }]), '次要')
  assert.equal(highestSeverityOf([{ severity: '提示' }]), '提示')
  assert.equal(highestSeverityOf([]), undefined)
  // 英文枚举兼容
  assert.equal(highestSeverityOf([{ severity: 'minor' }, { severity: 'critical' }]), 'critical')
})

test('F056-CODE-024：慢响应乱序返回与任务切换/卸载时，旧请求被 guard 丢弃绝不回滚状态', () => {
  const g = createSummaryRequestGuard()
  const t1 = g.begin('tsk_A')
  const t2 = g.begin('tsk_A')
  assert.equal(g.isLatest('tsk_A', t1), false, '旧轮询慢响应不得覆盖新轮询')
  assert.equal(g.isLatest('tsk_A', t2), true)

  const t3 = g.begin('tsk_B')
  assert.equal(g.isLatest('tsk_A', t2), false, '切换任务后上一任务响应不得落盘')
  assert.equal(g.isLatest('tsk_B', t3), true)

  g.invalidate()
  assert.equal(g.isLatest('tsk_B', t3), false, '卸载清理后在途请求不得写入')
})
