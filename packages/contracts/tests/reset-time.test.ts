/**
 * F014 T007 / T008（spec FR-008；design §4「失败的 resetsAt」、§5「Codex try again at 解析」）——CLI 只给钟点时推出真实的重置时刻。
 *
 * 锁：钟点 → 该时区（缺省本机时区）里**下一个**该钟点（已过去则顺延一天）；带日期时取该日；DST 切换日按当地时间换算；
 * 认不出的文本给 `undefined`（不估算）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { nextWallClock, parseClockText } from '../src/index.ts'

const NOW = Date.parse('2026-10-31T10:00:00.000Z') // 上海 18:00

test('parseClockText：12 小时制与 24 小时制、可带分钟与秒', () => {
  assert.deepEqual(parseClockText('10:20pm'), { hour: 22, minute: 20, second: 0 })
  assert.deepEqual(parseClockText('3am'), { hour: 3, minute: 0, second: 0 })
  assert.deepEqual(parseClockText('12am'), { hour: 0, minute: 0, second: 0 })
  assert.deepEqual(parseClockText('12:05 PM'), { hour: 12, minute: 5, second: 0 })
  assert.deepEqual(parseClockText('5:44:30 PM'), { hour: 17, minute: 44, second: 30 })
  assert.deepEqual(parseClockText('17:44'), { hour: 17, minute: 44, second: 0 })
  for (const bad of ['', 'soon', '25:00', '13pm', '10:61am', '0am']) assert.equal(parseClockText(bad), undefined, bad)
})

test('nextWallClock：同一天还没到 → 当天；已过 → 次日', () => {
  assert.equal(nextWallClock({ hour: 22, minute: 20, second: 0 }, NOW, 'Asia/Shanghai'), Date.parse('2026-10-31T14:20:00.000Z'))
  assert.equal(nextWallClock({ hour: 3, minute: 0, second: 0 }, NOW, 'Asia/Shanghai'), Date.parse('2026-10-31T19:00:00.000Z'), '上海次日 03:00')
  assert.equal(nextWallClock({ hour: 18, minute: 0, second: 0 }, NOW, 'Asia/Shanghai'), Date.parse('2026-11-01T10:00:00.000Z'), '恰好此刻 → 下一次')
})

test('nextWallClock：时区缺省取本机，非法时区返回 undefined', () => {
  const local = nextWallClock({ hour: 23, minute: 59, second: 0 }, NOW)
  assert.ok(local !== undefined && local > NOW && local - NOW <= 24 * 3_600_000)
  assert.equal(nextWallClock({ hour: 1, minute: 0, second: 0 }, NOW, 'Not/AZone'), undefined)
})

test('nextWallClock：DST 结束日（纽约 2026-11-01 两点回拨）按当地时间换算', () => {
  const before = Date.parse('2026-11-01T04:00:00.000Z') // 纽约 00:00 EDT
  assert.equal(nextWallClock({ hour: 9, minute: 0, second: 0 }, before, 'America/New_York'), Date.parse('2026-11-01T14:00:00.000Z'), '回拨后是 EST（UTC-5）')
})

test('nextWallClock：带日期时取该日（Codex「on Nov 1」）', () => {
  assert.equal(nextWallClock({ hour: 9, minute: 30, second: 0, month: 11, day: 3 }, NOW, 'Asia/Shanghai'), Date.parse('2026-11-03T01:30:00.000Z'))
  assert.equal(nextWallClock({ hour: 9, minute: 30, second: 0, month: 1, day: 2 }, NOW, 'Asia/Shanghai'), Date.parse('2027-01-02T01:30:00.000Z'), '日期已过 → 次年')
})
