/**
 * T104 [TEST] · 旅程 J4：手工转述判定（spec US-004.1–.3；FR-007；AC-008）。服务层；粘贴提示的浏览器侧由 T021 承担。
 *
 * 判定表：只有「粘贴标记 + 指纹命中本次装配来源」判 true；指纹 = 规范化后 ≥ 40 字符的公共子串（design §4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CLAUDE, CODEX, createJourneyHarness, openTaskRoom, sendAndDeliver } from './helpers.ts'
import type { JourneyHarness } from './helpers.ts'
import type { Room } from '@qiaozhi/orkest-core-domain'

const EARLIER = '安装前先确认 Node 版本不低于 22.19，并执行 corepack enable 启用 pnpm，否则 lockfile 会被改写。'

async function roomWithHistory(h: JourneyHarness): Promise<Room> {
  const { room } = await openTaskRoom(h)
  await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-0', body: `@codex ${EARLIER}`, mentions: [CODEX], mode: 'plan' })
  return room
}

/** 在指令里拼进一段「粘贴」文本，返回正文与粘贴标记（UTF-16 偏移）。 */
function withPaste(prefix: string, pasted: string): { body: string; pasteMarks: { start: number; end: number }[] } {
  return { body: `${prefix}${pasted}`, pasteMarks: [{ start: prefix.length, end: prefix.length + pasted.length }] }
}

test('J4.1 纯手打 → context_manual = false', async () => {
  const h = await createJourneyHarness()
  try {
    const room = await roomWithHistory(h)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', body: `@claude 按之前说的：${EARLIER}`, mentions: [CLAUDE], mode: 'implement' })
    assert.equal(d.context_manual, false, '手打转述判 false（宁可漏判）')
  } finally { await h.close() }
})

test('J4.2 粘贴且指纹命中本次装配来源 → true', async () => {
  const h = await createJourneyHarness()
  try {
    const room = await roomWithHistory(h)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', mentions: [CLAUDE], mode: 'implement', ...withPaste('@claude 注意：', EARLIER) })
    assert.deepEqual(d.paste_marks, [{ start: '@claude 注意：'.length, end: '@claude 注意：'.length + EARLIER.length }], '粘贴标记在提交时落盘')
    assert.equal(d.context_manual, true)
  } finally { await h.close() }
})

test('J4.3 粘贴装配范围外的新信息 → false', async () => {
  const h = await createJourneyHarness()
  try {
    const room = await roomWithHistory(h)
    const outside = '外部文档说：Windows 上 corepack 需要管理员权限运行，否则会报 EPERM，这一点 README 里还没有提到过。'
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', mentions: [CLAUDE], mode: 'implement', ...withPaste('@claude 参考：', outside) })
    assert.equal(d.context_manual, false)
  } finally { await h.close() }
})

test('J4.4 短于阈值的粘贴不参与比较 → false', async () => {
  const h = await createJourneyHarness()
  try {
    const room = await roomWithHistory(h)
    const short = EARLIER.slice(0, 20)
    const d = await sendAndDeliver(h, { roomId: room.room_id, clientMessageId: 'm-1', mentions: [CLAUDE], mode: 'implement', ...withPaste('@claude 就是 ', short) })
    assert.equal(d.context_manual, false)
  } finally { await h.close() }
})
