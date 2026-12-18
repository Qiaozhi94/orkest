import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { Browser } from 'playwright'
import type { Dsh, StartOptions } from '../dsh.ts'
import { installNotifyEnv, setFocus, waitNotifyReady, waitRecords } from '../notify.ts'
import { sendVia, waitTerminal } from '../evidence.ts'
import { seedTaskListing } from '../f056-task-list.ts'
import { callRemote } from '../remote.ts'
import { createProjectPair, waitActionInboxApprovals } from '../workbench-f056.ts'
import { models } from './adapters.ts'

export const roomDesignEntry = {
  extraPlugins: [fileURLToPath(new URL('.', import.meta.url))],
  extraRows: [{ id: 'orkest-room-design', name: '@qiaozhi/orkest-room-design' }],
} as const satisfies StartOptions

export const roomDesignHost = {
  artifact: true,
  evidence: true,
  notify: true,
  executors: 'fake',
  taskDefaults: { showKey: true, defaultTier: 'standard' },
  processEnv: { ORKEST_ROOM_DESIGN: '1' },
} as const satisfies StartOptions

/** 只向新建的临时实例写入样本。消息、收件人、审批、产出均通过正式服务生成。 */
export async function seedDesign(browser: Browser, dsh: Dsh, advanceClock?: () => void) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  try {
    await installNotifyEnv(page, { permission: 'default' })
    await page.goto(dsh.url)
    await waitNotifyReady(page)
    await setFocus(page, false)
    await page.click('[data-rail-item="task"]')
    await page.waitForSelector('[data-orkest-workbench]')
    advanceClock?.()
    const { projectA, projectB } = await createProjectPair(page, dsh.root, 'design', true)
    const { taskA } = await seedTaskListing(page, {
      projectA: projectA.project_id, projectB: projectB.project_id, onDraft: async () => {},
    }, advanceClock)
    const { options } = await callRemote<{ options: { comboRef: string }[] }>(page, 'orkestProjection/startOptions', { _input: {} })
    const refs = models.map(({ id, model, effort }) => `${id}//${encodeURIComponent(model)}/${effort}`)
    for (const ref of refs) assert(options.some(o => o.comboRef === ref), '缺少模拟组合 ' + ref + '，可用 ' + options.map(o => o.comboRef).join('、'))
    const { roomId } = taskA
    await dsh.setControl({ scriptedTurn: {
      markers: '[output:payments.ts] [output:test-report.md]',
      files: { 'payments.ts': '// 使用订单号校验幂等性', 'test-report.md': '# 支付回归检查\n\n18 项通过。' },
      answer: '已把订单号作为幂等键，并补上连续提交的回归测试。单元测试 18 项全部通过，集成测试还需要访问本地数据库。',
    } })
    advanceClock?.()
    const first = await sendVia(page, roomId, { comboRef: refs[0]!, mode: 'implement', body: '按订单号做幂等处理，补上集成测试。' })
    assert.equal((await waitTerminal(page, roomId, first)).state, 'settled')
    await dsh.setControl({ scriptedTurn: {
      markers: '', answer: '两个请求同时读到未支付状态时，仍可能分别发起扣款。建议先用唯一约束锁定订单号，再调用支付网关。',
    } })
    advanceClock?.()
    const second = await sendVia(page, roomId, { comboRef: refs[1]!, mode: 'verify', body: '检视一下并发请求会不会重复扣款。', subjectDispatchId: first })
    assert.equal((await waitTerminal(page, roomId, second)).state, 'settled')
    await dsh.setControl({ scriptedTurn: undefined, approvalCommands: ['运行支付模块集成测试', '读取支付网关日志'] })
    advanceClock?.()
    await sendVia(page, roomId, { comboRef: refs[2]!, mode: 'discuss', body: '核对订单流水和两次扣款的时间。' })
    await waitActionInboxApprovals(page, roomId, 2)
    await dsh.setControl({ approvalCommands: undefined, scriptedTurn: { markers: '', answer: '已收到这条演示指令。没有调用真实模型或修改项目。' } })
    await waitRecords(dsh.root, record => record.room_id === roomId && record.code === 'waiting_approval')
    await page.click('[data-ntf-bell]')
    await page.locator('[data-ntf-row] [data-notify-request]').first().waitFor()
    const older = await page.locator('[data-ntf-mark]').evaluateAll(nodes =>
      nodes.slice(3).map(node => node.getAttribute('data-ntf-mark')!))
    if (older.length) await callRemote(page, 'orkestNotify/markRead', { input: { ids: older, via: 'mark' } })
    await page.locator('[data-ntf-bell][data-ntf-unread="3"]').waitFor()
    return taskA
  } finally { await page.close() }
}
