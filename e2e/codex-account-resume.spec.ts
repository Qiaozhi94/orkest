/** F054 T011 / AC-003: two Codex turns overlap and both keep their threads across a dsh restart. */
import assert from 'node:assert/strict'
import { mkdirSync, chmodSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import type { Page } from 'playwright'
import { SKIP, useEnv } from './support/orkest.ts'
import { fakeCodexAccounts } from './support/fake-codex-accounts.ts'
import { callRemote, createTaskDirect, workspaceProjectId } from './support/remote.ts'
import { openTask } from './support/evidence.ts'

const fixture = SKIP === undefined ? fakeCodexAccounts() : undefined
const env = useEnv({ executors: 'real', ...(fixture === undefined ? {} : { processEnv: fixture.env }) })
after(() => fixture?.close())

interface Party { readonly participant_id: string; readonly combo_ref?: string; readonly preferred_combo_ref?: string }
interface Dispatch { readonly target_participant_id: string; readonly state: string; readonly combo_snapshot: { readonly executor_id?: string } }
interface RoomData { readonly participants: readonly Party[]; readonly dispatches: readonly Dispatch[] }
const readRoom = (page: Page, roomId: string) => callRemote<RoomData>(page, 'orkestProjection/roomView', { input: { roomId } })
const send = (page: Page, roomId: string, body: string, mentions: readonly object[]) => callRemote<{ ok: boolean; message?: string }>(page, 'orkestDispatch/send', {
  input: { roomId, mode: 'discuss', clientMessageId: randomUUID(), body, mentions },
})

async function waitFor<T>(read: () => Promise<T> | T, ready: (state: T) => boolean, message: string): Promise<T> {
  const deadline = Date.now() + 25_000
  let value = await read()
  while (!ready(value) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
    value = await read()
  }
  assert.ok(ready(value), message)
  return value
}

test('F054: overlapping Codex accounts resume their own original threads and contexts', { skip: SKIP, timeout: 180_000 }, async () => {
  assert.ok(fixture)
  const { dsh } = env.current
  const accountsDir = join(dsh.profileDir, 'orkest', 'codex-accounts')
  const extraHome = join(accountsDir, 'gpt-5x')
  mkdirSync(extraHome, { recursive: true, mode: 0o700 })
  chmodSync(accountsDir, 0o700)
  writeFileSync(join(extraHome, 'approved-for-test'), '')
  let page = await env.current.open()
  const projectId = await workspaceProjectId(page, join(dsh.root, 'workspace'))
  const { task, room } = await createTaskDirect(page, 'F054 双账号原 thread 续接', projectId)
  const roomId = room.room_id
  await callRemote(page, 'orkestProjection/recheckRuntime', { input: { executorId: 'codex-gpt-5x' } })
  const comboOptions = await waitFor(
    () => callRemote<{ options: readonly { executorId: string; comboRef: string; availability?: string }[] }>(page, 'orkestProjection/startOptions', { _input: {} }),
    data => ['codex', 'codex-gpt-5x'].every(id => data.options.some(o => o.executorId === id && o.availability === 'available')),
    '两个登录账号的同一模型都可派工',
  )
  await openTask(page, task.task_id)
  await page.locator('[data-tab="room"]').click()
  const mentions = ['codex', 'codex-gpt-5x'].map(id => ({ comboRef: comboOptions.options.find(o => o.executorId === id && o.availability === 'available')!.comboRef }))
  fixture.holdTurns()
  let overlaps
  try {
    const response = await send(page, roomId, '开始两个在飞轮次', mentions)
    assert.ok(response.ok, response.message)
    overlaps = await waitFor(() => fixture.events().filter(e => e.method === 'turn-started'), events => events.length === 2, '两个 Codex turn 同时在飞')
    assert.equal(fixture.events().filter(e => e.method === 'turn-completed').length, 0)
    const running = page.locator('[data-dispatch-row][data-observed="running"]')
    await running.nth(1).waitFor()
    for (const card of await running.all()) {
      const paragraphs = card.locator('[data-answer-text] p')
      await paragraphs.nth(1).waitFor()
      assert.deepEqual(await paragraphs.allTextContents(), ['第 1 步。正在核对。', '第 2 步。继续执行。'])
      assert.equal(await card.locator('[data-member-header] [data-approvals-note]').count(), 0)
    }
    const hostLog = dsh.log()
    for (const executorId of ['codex', 'codex-gpt-5x']) {
      assert.ok(hostLog.split('\n').some(line => line.includes(`[codex.approval] {"executorId":"${executorId}","method":"thread/start"`)
        && line.includes('"reportedApprovalPolicy":"on-request","reportedSandbox":"workspaceWrite"')))
    }
  } finally {
    fixture.releaseTurns()
  }
  assert.deepEqual(new Set(overlaps.map(e => e.home)), new Set([fixture.defaultHome, extraHome]))
  await waitFor(() => fixture.events().filter(e => e.method === 'turn-completed'), events => events.length === 2, '两个轮次都返回原账号上下文')
  const roomBefore = await waitFor(() => readRoom(page, roomId), value => value.dispatches.length === 2 && value.dispatches.every(d => d.state === 'settled'), '派工已结算')
  const answers = page.locator('[data-dispatch-row] [data-answer="complete"]')
  await answers.nth(1).waitFor()
  for (const answer of await answers.all()) {
    const paragraphs = await answer.locator('[data-answer-text] p').allTextContents()
    assert.deepEqual(paragraphs.slice(0, 2), ['第 1 步。正在核对。', '第 2 步。继续执行。'])
  }
  const privateTurn = overlaps.find(turn => turn.home === extraHome)
  assert.ok(privateTurn?.threadId)
  for (const path of [join(extraHome, 'sessions', privateTurn.threadId + '.jsonl'), join(extraHome, 'log', '.sqlite-maintenance.lock')]) {
    assert.equal(statSync(path).mode & 0o022, 0, 'BUG-20261211001：新文件不可被组或其他用户写入')
  }
  const participantIds = roomBefore.dispatches.map(d => d.target_participant_id)
  assert.equal(new Set(participantIds).size, 2)
  const ownerOf = new Map(roomBefore.dispatches.map(d => [d.target_participant_id, d.combo_snapshot.executor_id]))
  assert.deepEqual(new Set(ownerOf.values()), new Set(['codex', 'codex-gpt-5x']))
  await page.close()

  await dsh.restart()
  page = await env.current.open()
  try {
    const response = await send(page, roomId, '请续接原上下文', participantIds.map(participantId => ({ participantId })))
    assert.ok(response.ok, response.message)
    const turns = await waitFor(() => fixture.events().filter(e => e.method === 'turn-completed'), values => values.length === 4, '重启后两个账号都续接')
    assert.equal(fixture.events().filter(e => e.method === 'thread-created').length, 2, '续接没有发送新的 thread/start')
    for (const first of overlaps) {
      assert.ok(fixture.events().some(e => e.method === 'thread-resumed' && e.home === first.home && e.threadId === first.threadId))
      const replayed = turns.slice(2).find(e => e.home === first.home)
      assert.equal(replayed?.threadId, first.threadId)
      assert.equal(replayed?.context, first.context)
    }
    const roomAfter = await readRoom(page, roomId)
    assert.deepEqual(new Map(roomAfter.dispatches.slice(2).map(d => [d.target_participant_id, d.combo_snapshot.executor_id])), ownerOf)
  } finally {
    await page.close()
  }
})
