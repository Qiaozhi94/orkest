/**
 * F038 T019（FR-007 任务内上下文）接线锁：任务会话 tab 的「＋ 新会话」是居中新建页——说明行「任务 · 名」、只读「随任务」审批档、
 * 项目 chip、附加、快捷起手；输入框是任务会话的 Composer（沿用 startRoom 带 taskId / 同任务预览 / 实例选择 / 派工附加字段）；
 * 任务关闭 / 归档时只读闸先于新建页。node 测试不加载 JSX，同 workbench-wiring 的做法；点按路径由 e2e/new-entry.spec.ts 覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')

test('工作台：草稿态渲染 TaskRoomHeadline + TaskRoomComposer（不再是旧的 RoomDraftNote）；只读闸先于草稿', () => {
  const wb = read('workbench.tsx')
  assert.match(wb, /roomDraft && selected\.taskId !== undefined \? <TaskRoomHeadline taskId=\{selected\.taskId\} taskTitle=\{taskNameOf\(/u)
  assert.doesNotMatch(wb, /RoomDraftNote/u)
  // 输入框区：lock 在前（草稿态的 lock 只含任务级闸，见 screenLockOf），其次草稿，最后普通输入框——任务关闭 / 归档时不能再从草稿里发。
  assert.match(wb, /const lock = view === undefined \? undefined : screenLockOf\(view, roomDraft\)/u)
  assert.match(wb, /composer=\{view !== undefined && \(lock !== undefined\s*\?\s*<ComposerLockBar lock=\{lock\} \/>\s*:\s*roomDraft && draftStore !== undefined && selected\.taskId !== undefined\s*\?\s*<TaskRoomComposer /u)
  assert.doesNotMatch(read('views/task/room-switch.tsx'), /RoomDraftNote/u)
})

test('任务内新建页：沿用任务会话的草稿适配（startRoom 带 taskId、同任务预览）；输入框是 Composer，工具行前置「附加」与只读「随任务」', () => {
  const pane = read('views/new-entry/task-room-new-pane.tsx')
  assert.match(pane, /const draftRoomId = draftRoomKeyOf\(taskId\)/u)
  assert.match(pane, /<Composer key=\{draftRoomId\} roomId=\{draftRoomId\}/u)
  assert.match(pane, /data-new-entry-tier="follow"/u)
  assert.match(pane, /data-new-entry-attach=""/u)
  assert.match(pane, /newEntryCopy\(\{ kind: 'room', taskId, taskTitle \}\)/u)
  const wb = read('workbench.tsx')
  assert.match(wb, /draftStoreOf\(store, api, selected\.taskId, selected\.roomId,/u)
  assert.match(wb, /store=\{draftStore\}/u)
  assert.match(read('views/task/room-draft.ts'), /api\.startRoom\(\{\s*taskId,/u)
})

test('附件在发送时并入正文且 clientMessageId 随附件变（同 id 异正文会被判冲突）；草稿按任务存本机', () => {
  const pane = read('views/new-entry/task-room-new-pane.tsx')
  assert.match(pane, /body: bodyWithAttachments\(input\.body, attachments\), clientMessageId: `\$\{input\.clientMessageId\}-\$\{sig\}`/u)
  assert.match(pane, /readDraft\(storage\(\), context\)/u)
  assert.match(pane, /writeDraft\(storage\(\), context, body\)/u)
})

test('Composer 的外部填入：seed（快捷起手 / 草稿）按 nonce 填入正文与行为，正文变化经 onDraftChange 回报', () => {
  const c = read('views/composer.tsx')
  assert.match(c, /leadingTools, seed, onDraftChange/u)
  assert.match(c, /setBody\(seed\.body\); setChosenMode\(seed\.mode\)/u)
  assert.match(c, /onDraftChange\?\.\(body\)/u)
  assert.match(c, /\{leadingTools\}/u)
})

test('F038-CODE-040：任务内新建页发送成功后显式清本机草稿（不依赖 Composer 卸载前的 effect）；被拒保留', async () => {
  const { clearDraftAfterSend } = await import('../src/client/views/new-entry/new-entry-model.ts')
  assert.equal(clearDraftAfterSend({ ok: true }), true)
  assert.equal(clearDraftAfterSend({ ok: false }), false, '首派被拒：草稿保留，原样重发命中同一会话')
  const pane = read('views/new-entry/task-room-new-pane.tsx')
  assert.match(pane, /if \(clearDraftAfterSend\(result\)\) \{ current\.current = ''; writeDraft\(storage\(\), context, ''\); writeRoomDraft\(draftRoomId, ''\) \}/u)
})

test('任务内新建页沿用 Composer 的归入实例选择：草稿视图保留 comboInstances，Composer 渲染 InstancePickRow', () => {
  const composer = read('views/composer.tsx')
  assert.match(composer, /<InstancePickRow pick=\{instancePick\}/u)
  assert.match(read('views/new-entry/task-room-new-pane.tsx'), /<Composer key=\{draftRoomId\} roomId=\{draftRoomId\} view=\{view\}/u)
  assert.match(read('workbench.tsx'), /view=\{draftViewOf\(view\)\}/u)
})
