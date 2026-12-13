/**
 * F044 T901 [TEST] · 旅程 j1：收件箱投影（US-001；FR-002 / IR-001；AC-001）。验收轨，只依据 spec / design §4 IR-001 / §5 的公开约定。
 *
 * 场景（同一 Host）：任务甲是一个 Room 两个成员（Codex、Claude Code）各一条待批准；任务乙一条待作答；任务丙一条执行失败；
 * 一个独立会话（无任务）一条待批准；任务丁一条讨论结束（弱提醒）。全部经公开 Remote 与假 CLI 事件流制造（支架见 ./inbox.ts）。
 *
 * 红灯期（2026-11-22）三条用例以 `todo` 挂红；T004 落地后已去掉 `todo` 转绿，断言未改。
 * 场景前提（提醒派生、批量预览）在调收件箱之前先断言，失败的原因只能是收件箱本身。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { CLAUDE, createHarness } from '../f035/harness.ts'
import type { Harness } from '../f035/harness.ts'
import {
  PROMPT, QUESTIONS, actionInbox, ask, askInput, attention, bash, cliSettles, discussionDone, entryOf, fail, member, openInbox, pendingRequests, preview,
  requestsOf, soloMember, strictTask,
} from './inbox.ts'
import type { ActionInboxEntry, InboxStream, Member } from './inbox.ts'

/** 任务甲：同一 Room 两个成员各一条待批准。 */
async function twoMembers(h: Harness): Promise<{ a: Member; b: Member }> {
  const roomId = await strictTask(h, '任务甲：缓存层')
  const a = await member(h, roomId, '成员 A')
  const b = await member(h, roomId, '成员 B', CLAUDE)
  assert.equal(a.roomId, b.roomId)
  await ask(h, a, 'rA1', 'cA1')
  await ask(h, b, 'rB1', 'cB1')
  return { a, b }
}

/** 收件箱条目去掉附件后的 AttentionView 部分（与 `orkestAttention.current()` 同一派生）。 */
const viewPart = (e: ActionInboxEntry): Record<string, unknown> => {
  const { approvals: _a, inputs: _i, ...rest } = e
  return rest
}

async function withInbox(h: Harness, body: (inbox: InboxStream) => Promise<void>): Promise<void> {
  const inbox = openInbox(h)
  try { await body(inbox) } finally { inbox.cancel() }
}

test('草稿目录被拒绝时，旅程报派工失败码和原因', async t => {
  const root = await mkdtemp(join(tmpdir(), 'f044-git-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.git'))
  const h = await createHarness({ scratchRoot: join(root, 'scratch') })
  try {
    const roomId = await strictTask(h, '草稿根被拒绝')
    await assert.rejects(member(h, roomId, '任务内派工'), /scratch_unavailable.*草稿目录位于 git 仓库/u)
    await assert.rejects(soloMember(h, '独立会话派工'), /scratch_unavailable.*草稿目录位于 git 仓库/u)
    assert.equal(h.opened.length, 0)
  } finally { await h.close() }
})

test('j1 首帧：列出全部强提醒（含独立会话）、弱提醒不在；待批准按 dispatchId 各挂各的 executionId / requestId，待作答带题目', async () => {
  const h = await createHarness()
  try {
    const { a, b } = await twoMembers(h)
    const asker = await member(h, await strictTask(h, '任务乙：要问的'), '成员 C')
    await askInput(h, asker, 'q1')
    const failing = await member(h, await strictTask(h, '任务丙：会失败的'), '成员 D')
    await fail(h, failing)
    const chat = await member(h, await strictTask(h, '任务丁：只讨论'), '成员 E')
    await discussionDone(h, chat)
    const solo = await soloMember(h, '独立会话的成员')
    await ask(h, solo, 'rS1', 'cS1')

    // 讨论完成不派生提醒。其他会话共 5 条强提醒，批量预览有 3 条待批准。
    const all = attention(h)
    const strong = all.filter(i => i.weak !== true)
    assert.equal(all.some(i => i.ref.id === chat.dispatchId), false)
    assert.deepEqual(strong.map(i => `${i.code}:${i.ref.id}`).sort(), [
      `failed:${failing.dispatchId}`, `waiting_approval:${a.dispatchId}`, `waiting_approval:${b.dispatchId}`, `waiting_approval:${solo.dispatchId}`, `waiting_input:${asker.dispatchId}`,
    ].sort(), '前提：五条强提醒')
    const batch = await preview(h)
    assert.equal(batch.length, 3, '前提：三条待批准')

    await withInbox(h, async inbox => {
      const first = await inbox.next(0, () => true, '首帧')
      assert.equal(inbox.frames.indexOf(first), 0)
      // 强提醒全集 = 提醒派生去掉弱提醒；每条的 AttentionView 部分与 orkestAttention.current() 同一派生。
      assert.deepEqual(first.map(e => e.sourceKey).sort(), strong.map(i => i.sourceKey).sort())
      for (const e of first) assert.deepEqual(viewPart(e), strong.find(i => i.sourceKey === e.sourceKey), `条目 ${e.sourceKey} 与提醒派生一致`)
      assert.equal(first.some(e => e.weak === true || e.code === 'member_done_discussion'), false, '弱提醒不列')
      assert.equal(first.some(e => e.ref.id === chat.dispatchId), false)

      // 待批准：同一 Room 两个成员各挂各的（按 dispatchId，不按 roomId）；独立会话的那条也在、没有 taskId。
      assert.deepEqual(requestsOf(entryOf(first, a.dispatchId)), [`${a.executionId}/rA1`])
      assert.deepEqual(requestsOf(entryOf(first, b.dispatchId)), [`${b.executionId}/rB1`])
      const soloEntry = entryOf(first, solo.dispatchId)
      assert.deepEqual(requestsOf(soloEntry), [`${solo.executionId}/rS1`])
      assert.equal(soloEntry?.roomId, solo.roomId)
      assert.equal(soloEntry?.taskId, undefined, '独立会话没有任务')
      // 审批附件与 previewApprovalBatch({all:true}) 的 ApprovalBatchItem 同一来源、同名字段。
      const attached = first.flatMap(e => (e.approvals ?? []).map(x => ({ entry: e, x })))
      assert.deepEqual(attached.map(({ x }) => `${x.executionId}/${x.requestId}`).sort(), [...pendingRequests(batch)].sort(), '三条待批准都挂上了，且只挂一次')
      for (const { entry, x } of attached) {
        assert.equal(x.dispatchId, entry.ref.id, '附件的 dispatchId 与所挂条目的 ref.id 相等')
        const item = batch.find(i => i.executionId === x.executionId && i.requestId === x.requestId)!
        assert.deepEqual(
          { executionId: x.executionId, requestId: x.requestId, dispatchId: x.dispatchId, subject: x.subject, askReason: x.askReason, redLineId: x.redLineId, redLineLabel: x.redLineLabel, combo: x.combo },
          { executionId: item.executionId, requestId: item.requestId, dispatchId: item.dispatchId, subject: item.subject, askReason: item.askReason, redLineId: item.redLineId, redLineLabel: item.redLineLabel, combo: item.combo },
        )
      }
      assert.deepEqual(entryOf(first, a.dispatchId)?.approvals?.[0]?.subject, bash('cA1'))

      // 待作答：带题目。
      const input = entryOf(first, asker.dispatchId, 'waiting_input')
      assert.ok(input, '待作答条目')
      assert.deepEqual(input.approvals ?? [], [], 'approvals 只在 waiting_approval 条目上')
      assert.equal(input.inputs?.length, 1)
      const q = input.inputs![0]!
      assert.deepEqual([q.executionId, q.requestId, q.message], [asker.executionId, 'q1', PROMPT])
      assert.deepEqual(JSON.parse(q.questionsJson ?? 'null'), QUESTIONS, 'questionsJson 是 InputQuestion[] 的 JSON')
      assert.notEqual(q.answerable, false, '可应答')
      assert.equal(q.origin, undefined)

      // 执行失败：在列、不带附件。
      const failed = entryOf(first, failing.dispatchId, 'failed')
      assert.ok(failed, '执行失败条目')
      assert.deepEqual([failed.approvals ?? [], failed.inputs ?? []], [[], []])

      // 一元查询与流的首帧同一结果。
      assert.deepEqual(await actionInbox(h), first)
    })
  } finally { await h.close() }
})

test('j1 推送：同一执行到达第二条审批、CLI 侧了结一条而另一条仍在时，流都推送（存储不变也推）', async () => {
  const h = await createHarness()
  try {
    const { a, b } = await twoMembers(h)
    await withInbox(h, async inbox => {
      const first = await inbox.next(0, () => true, '首帧')
      assert.deepEqual(requestsOf(entryOf(first, a.dispatchId)), [`${a.executionId}/rA1`])

      // 同一执行第二条并发审批：执行仍是 waiting_approval（observed_state 不变），只有待答账本变了。
      let from = inbox.frames.length
      await ask(h, a, 'rA2', 'cA2')
      assert.equal((await h.execution(a.roomId, a.dispatchId)).observed_state, 'waiting_approval')
      const second = await inbox.next(from, f => requestsOf(entryOf(f, a.dispatchId)).length === 2, '第二条审批')
      assert.deepEqual(requestsOf(entryOf(second, a.dispatchId)), [`${a.executionId}/rA1`, `${a.executionId}/rA2`], '两条都挂在成员 A 的派工上')
      assert.deepEqual(requestsOf(entryOf(second, b.dispatchId)), [`${b.executionId}/rB1`], '成员 B 不受影响')

      // CLI 侧了结 rA1（tool_result 先到），rA2 仍待答。
      from = inbox.frames.length
      await cliSettles(h, a, 'rA1', 'cA1')
      assert.deepEqual([...pendingRequests(await preview(h))].sort(), [`${a.executionId}/rA2`, `${b.executionId}/rB1`].sort(), '前提：账本已移出 rA1')
      const third = await inbox.next(from, f => requestsOf(entryOf(f, a.dispatchId)).length === 1, 'CLI 侧了结一条')
      const entryA = entryOf(third, a.dispatchId)
      assert.ok(entryA, '另一条仍在：条目还在')
      assert.deepEqual(requestsOf(entryA), [`${a.executionId}/rA2`])
      assert.deepEqual(requestsOf(entryOf(third, b.dispatchId)), [`${b.executionId}/rB1`])
    })
  } finally { await h.close() }
})

test('j1 取消：abort 后流即结束（正常退出、不抛错），之后的变化不再推送', async () => {
  const h = await createHarness()
  try {
    const { a } = await twoMembers(h)
    const inbox = openInbox(h)
    try {
      await inbox.next(0, () => true, '首帧')
      inbox.cancel()
      assert.equal(await inbox.ended(1_000), true, '取消后 1 s 内流结束')
      assert.equal(inbox.error(), undefined)
      const count = inbox.frames.length
      await ask(h, a, 'rA2', 'cA2')
      await new Promise(resolve => setTimeout(resolve, 200))
      assert.equal(inbox.frames.length, count, '取消后不再推送')
    } finally { inbox.cancel() }
  } finally { await h.close() }
})
