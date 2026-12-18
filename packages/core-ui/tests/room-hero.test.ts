/**
 * 2026-10-12：新建会话的居中形态（照 dsh 原生 hero）——空 Room 与「＋」草稿里标题与输入框整组居中，任务与会话一致。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { heroSubtitleOf, isEmptyRoom, SOLO_SUBTITLE } from '../src/client/room-hero-model.ts'

const emptyView = { room: null, participants: [], messages: [], dispatches: [], executions: [], timeline: [], attention: [], coordinatorCalls: [] } as never

test('空 Room（没有消息 / 派工 / 提醒 / 发送中的派工）才用居中形态；没读到 Room 不用', () => {
  assert.equal(isEmptyRoom(emptyView), true)
  assert.equal(isEmptyRoom(undefined), false)
  assert.equal(isEmptyRoom({ ...(emptyView as object), attention: [{ ref: { kind: 'room', id: 'r' } }] } as never), false, '有提醒行就不是空的')
})

test('说明：独立会话写不属于任务；任务会话写任务名，没有标题取目标首行', () => {
  assert.equal(heroSubtitleOf(undefined, true), SOLO_SUBTITLE)
  assert.equal(heroSubtitleOf({ title: '修 README', goal: 'x' }, false), '任务 · 修 README')
  assert.equal(heroSubtitleOf({ goal: '把安装段写清楚\n顺便补示例' }, false), '任务 · 把安装段写清楚')
  assert.equal(heroSubtitleOf({ title: '  ', goal: '' }, false), '任务会话')
})

test('接线：任务面与会话面（含两处「＋」草稿）都经 RoomStage 渲染，输入框带 hero', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const workbench = read('workbench.tsx')
  assert.match(workbench, /<RoomStage hero=\{hero\}/)
  assert.match(workbench, /roomDraft \|\| isEmptyRoom\(view, state\.optimistic\)/)
  assert.equal((workbench.match(/hero=\{hero\} \/>/g) ?? []).length, 1, '普通 Room 的输入框带 hero；任务内「＋ 新会话」草稿的输入框在 TaskRoomComposer 里带 hero')
  assert.match(read('views/new-entry/task-room-new-pane.tsx'), /store=\{sendingStore\} api=\{api\} inflight=\{inflight\} hero\n/)
  const pane = read('views/threads/orkest-room-pane.tsx')
  assert.match(pane, /<RoomStage hero=\{hero\} scrollAnchor/)
  // BUG-20261031003：两处「＋」草稿（任务面 / 会话面）的 NewEntryPane 照 dsh 新会话页整组上下居中（不再用 RoomStage 的上下两半）。
  const entry = read('views/new-entry/new-entry-pane.tsx')
  assert.doesNotMatch(entry, /<RoomStage/u, 'NewEntryPane 不再经 RoomStage')
  assert.match(entry, /data-new-entry-stage="" style=\{\{ flex: '1 1 0', minHeight: 0, overflow: 'auto'/u, '整组在可滚动的居中舞台里')
  assert.match(entry, /margin: 'auto 0'/u, '用 margin: auto 居中（放不下时顶部不被裁掉）')
  assert.match(read('views/new-entry/task-room-new-pane.tsx'), /<HeroHeadline title=\{copy\.title\} subtitle=\{copy\.subtitle\}/, '任务内「＋ 新会话」的标题块')
  assert.match(read('views/room-timeline.tsx'), /<HeroHeadline subtitle=\{heroSubtitle \?\? SOLO_SUBTITLE\}/)
})

test('F038-CODE-007：居中页标题——调用方给了就用（新建任务页「开始一个任务」），没给才是缺省「开始一个会话」', async () => {
  const { headlineTitleOf } = await import('../src/client/room-hero-model.ts')
  const { newEntryCopy } = await import('../src/client/views/new-entry/new-entry-model.ts')
  assert.equal(headlineTitleOf(newEntryCopy({ kind: 'task' }).title), '开始一个任务')
  assert.equal(headlineTitleOf(undefined), '开始一个会话')
  assert.equal(headlineTitleOf(newEntryCopy({ kind: 'room' }).title), '开始一个会话')
})

test('F038-CODE-007 接线：HeroHeadline 经 headlineTitleOf 取标题，新建页把 copy.title 传进去', async () => {
  const read = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  assert.doesNotMatch(read('views/room-hero.tsx'), /◆/u)
  assert.match(read('views/room-hero.tsx'), /fontSize: 26, lineHeight: '36px', fontWeight: 600.*\{headlineTitleOf\(title\)\}/u)
  assert.match(read('views/new-entry/new-entry-pane.tsx'), /<HeroHeadline title=\{copy\.title\}/u)
})

test('F038-CODE-006：任务显示名——标题优先，没有标题取目标首行，都没有为空；说明行「任务 · 名」据此', async () => {
  const { taskNameOf, heroSubtitleOf } = await import('../src/client/room-hero-model.ts')
  assert.equal(taskNameOf({ title: ' 修缓存 ', goal: '目标' }), '修缓存')
  assert.equal(taskNameOf({ goal: '第一行\n第二行' }), '第一行')
  assert.equal(taskNameOf({ goal: '   ' }), '')
  assert.equal(taskNameOf(undefined), '')
  assert.equal(heroSubtitleOf({ goal: '第一行\n第二行' }, false), '任务 · 第一行')
  assert.equal(heroSubtitleOf({ goal: '' }, false), '任务会话')
})
