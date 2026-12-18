/** v2.0 任务工作面及设置下方的任务列表，用隔离实例的真实任务接口建立，不改 DOM 或截图。 */
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import { callRemote, createTaskDirect } from './remote.ts'
import { closeTaskDirect } from './notify.ts'

const groups = [
  ['修复订单重复扣款'],
  ['优化会话消息加载', '补齐退款状态通知', '修复快捷键冲突', '同步会话草稿', '修正订单金额舍入', '补齐订单导出字段'],
  ['统一运费计算精度', '整理本周发布记录'],
] as const

// 原稿里任务标题和目标分开保存。新任务的默认会话名称来自目标首行。
const goals = new Map<string, string>([
  [groups[0][0], '同一订单重复提交时只扣款一次，并保留完整的支付流水。'],
  [groups[1][0], '首屏仅加载最近 50 条消息，向上滚动时按需加载历史消息。'],
])

interface ListingScenario {
  projectA: string
  projectB: string
  onDraft: (roomId: string) => Promise<void>
}

export async function seedTaskListing(page: Page, scenario?: ListingScenario, advanceClock?: () => void) {
  const records = new Map<string, { taskId: string; roomId: string }>()
  const orkestTasks = new Set<string>(['优化会话消息加载', '修复快捷键冲突', '同步会话草稿'])
  for (const group of groups) {
    for (const title of [...group].reverse()) {
      advanceClock?.()
      const project = title === groups[2][1] ? undefined
        : orkestTasks.has(title) ? scenario?.projectB : scenario?.projectA
      const goal = goals.get(title) ?? title
      const { task, room } = await createTaskDirect(page, goal, project)
      const taskId = task.task_id
      if (goal !== title) {
        const updated = await callRemote<{ title?: string }>(page, 'orkestTasks/setTitle', { input: { taskId, title } })
        assert.equal(updated.title, title)
        if (title === groups[0][0]) {
          const renamed = await callRemote<{ title?: string }>(page, 'orkestRooms/renameRoom', { input: { roomId: room.room_id, title } })
          assert.equal(renamed.title, title)
        }
      }
      records.set(title, { taskId, roomId: room.room_id })
      if (title === groups[1][3]) await scenario?.onDraft(room.room_id)
      if (group === groups[0]) await callRemote(page, 'orkestTasks/setFlags', { input: { taskId, pinned: true } })
      if (group === groups[2]) await closeTaskDirect(page, taskId)
    }
  }
  await checkTaskListing(page)
  const taskA = records.get(groups[0][0])
  const taskB = records.get(groups[1][0])
  assert.ok(taskA && taskB)
  return { taskA, taskB }
}

export async function checkTaskListing(page: Page) {
  await page.waitForFunction(() => document.querySelectorAll('[data-rail-section="closed"] [data-task-row]').length === 2)
  const list = page.locator('[data-rail-pane="task"]')
  assert.deepEqual(await list.locator('h3').allTextContents(), ['置顶', '最近', '已关闭'])
  assert.deepEqual(await list.locator('.entry-copy strong').allTextContents(), groups.flat())
}
