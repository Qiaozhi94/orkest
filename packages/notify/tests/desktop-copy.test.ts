/**
 * F020 T012：桌面通知文案与路由日志行（spec FR-007 / NFR-003 / TR-001；design §4「桌面通知参数」「Event / Trace Contract」）。
 *
 * 重点是「什么都不漏」：夹具把派工指令、回答正文、工具名与工具参数塞进 summary 等字段，断言桌面正文与日志行里从不出现。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ATTENTION_CODES, WEAK_ATTENTION_CODES } from '@qiaozhi/orkest-core-domain'

import { DESKTOP_BODY_OF_CODE, FALLBACK_DESKTOP_BODY, desktopBodyOf, desktopNotice, routeLogLine } from '../src/index.ts'
import type { NotificationRecord } from '../src/index.ts'

/** design §4 表，逐句抄写。 */
const EXPECTED: Readonly<Record<string, string>> = {
  waiting_approval: '有一条审批等待你处理',
  waiting_input: '成员在等你回答',
  recommendation_pending: '有一条推荐等你确认',
  suggestions_conflict: '几条推荐互相冲突，需要你选',
  member_done_no_suggestion: '成员做完了，没有给出下一步',
  member_done_nothing_next: '成员认为无需下一步，等你确认',
  coordinator_nothing_next: '协调者认为无需下一步，等你确认',
  schedule_due: '预约的派工到点了，等你确认',
  schedule_postponed: '预约的派工已顺延，请留意',
  verify_no_verdict: '验证没有给出结论',
  verify_needs_user: '验证需要你判断',
  execute_awaiting_check: '执行结果等你核对',
  failed: '一次执行失败了',
  unknown: '一次执行结果未知',
  coordinator_failed: '协调调用失败了',
}

/** 不得出现在桌面正文与日志里的东西（指令、回答、工具名、工具参数）。 */
const SECRETS = [
  '请把 src/auth.ts 里的 token 校验改成常量时间比较',
  '我已经完成了修改，测试全部通过',
  'Bash',
  'mcp__orkest__handoff',
  'rm -rf /home/tester/.ssh',
  '{"command":"cat ~/.codex/auth.json"}',
] as const

function poisoned(code: string, extra: Partial<NotificationRecord> = {}): NotificationRecord {
  return {
    occurrence_id: `${code}:dsp_1#2`,
    id: 'ntf_abc',
    source_key: `${code}:dsp_1`,
    seq: 2,
    code: code as NotificationRecord['code'],
    kind: 'approval',
    room_id: 'room_1',
    task_id: 'task_1',
    ref: { kind: 'dispatch', id: 'dsp_1' },
    summary: SECRETS.join(' | '),
    task_title: '修登录',
    room_title: '主会话',
    opened_at: '2026-10-31T08:00:00.000Z',
    created_at: '2026-10-31T08:00:00.000Z',
    delivery: 'desktop',
    delivery_reason: '没有页面聚焦，桌面',
    delivered_to: 'peer_1',
    ack_reason: SECRETS[4],
    ...extra,
  }
}

function assertClean(text: string): void {
  for (const s of SECRETS) assert.equal(text.includes(s), false, `「${s}」漏进了：${text}`)
}

test('每个强提醒码都有一句桌面正文，与 design §4 一致；集合与 ATTENTION_CODES 对齐', () => {
  const strong = ATTENTION_CODES.filter(c => !WEAK_ATTENTION_CODES.has(c))
  assert.deepEqual(Object.keys(DESKTOP_BODY_OF_CODE).sort(), [...strong].sort())
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...strong].sort(), '本测试的期望表须随 design §4 一起补')
  for (const code of strong) {
    assert.equal(desktopBodyOf(code), EXPECTED[code], code)
    assert.ok(desktopBodyOf(code).length > 0)
  }
})

test('未登记的码（及原型链上的名字）用兜底句', () => {
  assert.equal(FALLBACK_DESKTOP_BODY, '有一条事项等你处理')
  assert.equal(desktopBodyOf('some_future_code'), FALLBACK_DESKTOP_BODY)
  assert.equal(desktopBodyOf('constructor'), FALLBACK_DESKTOP_BODY)
})

test('最简正文：标题恒为 Orkest、正文只有句子、tag 按 Room、renotify 为 false', () => {
  const n = desktopNotice(poisoned('waiting_approval'), { detail: 'minimal' })
  assert.deepEqual(n, { title: 'Orkest', body: '有一条审批等待你处理', tag: 'orkest-room-room_1', renotify: false })
})

test('desktopDetail=title：附「· <任务标题>」，没有任务标题时用会话标题，都没有则不附', () => {
  assert.equal(desktopNotice(poisoned('failed'), { detail: 'title' }).body, '一次执行失败了 · 修登录')
  assert.equal(desktopNotice(poisoned('failed', { task_title: undefined }), { detail: 'title' }).body, '一次执行失败了 · 主会话')
  assert.equal(desktopNotice(poisoned('failed', { task_title: '  ', room_title: undefined }), { detail: 'title' }).body, '一次执行失败了')
  assert.equal(desktopNotice(poisoned('failed', { task_title: undefined, room_title: undefined }), { detail: 'title' }).body, '一次执行失败了')
  // 标题始终不进 title 字段。
  assert.equal(desktopNotice(poisoned('failed'), { detail: 'title' }).title, 'Orkest')
})

test('FR-007 附标题（正面）：附的就是记录里的显示标题，单行、不超过 40 字；没有任务标题时用会话标题', () => {
  const body = desktopNotice(poisoned('failed', { task_title: '整理发布说明' }), { detail: 'title' }).body
  assert.equal(body, '一次执行失败了 · 整理发布说明')
  const renamed = desktopNotice(poisoned('failed', { task_title: undefined, room_title: '改过名的会话' }), { detail: 'title' }).body
  assert.equal(renamed, '一次执行失败了 · 改过名的会话', '附的是记录里的标题（改名后写进记录的是新名，由 watcher.test.ts 与 core-service attention-service.test.ts 证明）')
  const long = desktopNotice(poisoned('failed', { task_title: '甲'.repeat(80) }), { detail: 'title' }).body
  const attached = long.split(' · ')[1] ?? ''
  assert.equal([...attached].length, 40)
  assert.equal(attached, `${'甲'.repeat(39)}…`)
})

test('FR-007 附标题（反面）：只取第一个非空行——第二行起的内容与第 41 字起的内容都不出现', () => {
  const firstLine = `${'乙'.repeat(45)}第四十六字以后`
  const title = `\n  \n${firstLine}\n第二行：rm -rf build/\n第三行 指令正文`
  const body = desktopNotice(poisoned('waiting_approval', { task_title: title }), { detail: 'title' }).body
  assert.doesNotMatch(body, /第二行|第三行|rm -rf|指令正文/u, '首行以外的内容不得出现')
  assert.doesNotMatch(body, /第四十六字以后/u, '第 41 字起的内容不得出现')
  assert.ok(!body.includes('\n'), '单行')
  assert.equal(body, `有一条审批等待你处理 · ${'乙'.repeat(39)}…`)
  const tabbed = desktopNotice(poisoned('failed', { task_title: '第一行\t带制表符\n第二行' }), { detail: 'title' }).body
  assert.equal(tabbed, '一次执行失败了 · 第一行 带制表符', '行内空白折成一个空格，第二行不拼进来')
  for (const sep of ['\r', '\u2028', '\u2029', '\r\n']) {
    assert.equal(desktopNotice(poisoned('failed', { task_title: `首行${sep}第二行` }), { detail: 'title' }).body, '一次执行失败了 · 首行', `分行符 ${JSON.stringify(sep)}`)
  }
})

test('FR-007 最简模式：任务 / 会话标题完全不出现', () => {
  const body = desktopNotice(poisoned('failed', { task_title: '任务标题甲', room_title: '会话标题乙' }), { detail: 'minimal' }).body
  assert.equal(body, '一次执行失败了')
  assert.doesNotMatch(body, /任务标题甲|会话标题乙/u)
})

test('合并时追加「（另有 n 条）」；n 为 0 或缺省不追加', () => {
  assert.equal(desktopNotice(poisoned('waiting_approval'), { detail: 'minimal', others: 2 }).body, '有一条审批等待你处理（另有 2 条）')
  assert.equal(desktopNotice(poisoned('waiting_approval'), { detail: 'title', others: 1 }).body, '有一条审批等待你处理 · 修登录（另有 1 条）')
  assert.equal(desktopNotice(poisoned('waiting_approval'), { detail: 'minimal', others: 0 }).body, '有一条审批等待你处理')
})

test('未登记的码：桌面正文用兜底句', () => {
  assert.equal(desktopNotice(poisoned('some_future_code'), { detail: 'minimal' }).body, FALLBACK_DESKTOP_BODY)
})

test('桌面通知从不带出指令、回答、工具名与工具参数（两种详略 × 全部码 × 合并）', () => {
  for (const code of [...ATTENTION_CODES, 'some_future_code']) {
    for (const detail of ['minimal', 'title'] as const) {
      const n = desktopNotice(poisoned(code), { detail, others: 3 })
      assertClean(`${n.title}\n${n.body}\n${n.tag}`)
    }
  }
})

test('路由日志行：notify route <occurrence_id> -> <delivery> (<reason>)', () => {
  assert.equal(routeLogLine(poisoned('waiting_approval')), 'notify route waiting_approval:dsp_1#2 -> desktop (没有页面聚焦，桌面)')
  assert.equal(
    routeLogLine({ occurrence_id: 'failed:dsp_9#1', delivery: 'unreachable', delivery_reason: '没有打开的页面' }),
    'notify route failed:dsp_9#1 -> unreachable (没有打开的页面)',
  )
})

test('日志行只取出现身份、去向与理由：summary、标题与 ack 原因都不进日志', () => {
  for (const code of ATTENTION_CODES) {
    const line = routeLogLine(poisoned(code))
    assertClean(line)
    assert.equal(line.includes('修登录'), false)
    assert.equal(line.includes('\n'), false)
  }
})

test('日志行压成一行（理由里意外的换行不拆成多行日志）', () => {
  const line = routeLogLine({ occurrence_id: 'failed:dsp_9#1', delivery: 'in_app', delivery_reason: '有页面聚焦\n页内' })
  assert.equal(line, 'notify route failed:dsp_9#1 -> in_app (有页面聚焦 页内)')
})
