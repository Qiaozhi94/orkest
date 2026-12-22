/**
 * 浏览器 E2E 的页面助手：起 dsh（`dsh.ts`）+ Chromium，打开 Orkest 工作面，封装建任务 / @ / 发送。
 * 选择器只用界面上稳定的 `data-*` 锚点与可见文案，不依赖样式。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before } from 'node:test'
import { chromium } from 'playwright'
import type { Browser, Locator, Page } from 'playwright'

import { e2eSkipReason, startDsh } from './dsh.ts'
import type { Dsh, StartOptions } from './dsh.ts'
import { callRemote, createTaskDirect } from './remote.ts'

export const SKIP = e2eSkipReason()

export interface Env {
  readonly dsh: Dsh
  readonly browser: Browser
  /** 新开一页并进入 Orkest 工作面（等到 Core 连上）；`beforeGoto` 在导航前执行（如 `routeWebSocket` 只拦截之后新建的连接）。 */
  open(options?: { readonly locale?: string; readonly beforeGoto?: (page: Page) => Promise<void> }): Promise<Page>
}

/**
 * 每个 spec 文件一套 dsh + 浏览器（用例之间靠各自新建的任务隔离）。
 * @returns 在 `before` 之后可用的环境句柄。
 */
export function useEnv(options: StartOptions = {}, browserArgs: readonly string[] = []): { readonly current: Env } {
  const holder: { current: Env } = { current: undefined as unknown as Env }
  if (SKIP !== undefined) return holder
  let dsh: Dsh | undefined
  let browser: Browser | undefined
  before(async () => {
    dsh = await startDsh(options)
    browser = await chromium.launch({ args: [...browserArgs] })
    const d = dsh
    const b = browser
    holder.current = {
      dsh: d,
      browser: b,
      async open(options) {
        const page = await b.newPage({ ...(options?.locale === undefined ? {} : { locale: options.locale }), viewport: { width: 1400, height: 900 } })
        await options?.beforeGoto?.(page)
        await page.addInitScript(() => {
          // 记下出现过的列表 / 时间线状态：loading 转瞬即逝，事后查不到。
          const seen: string[] = []
          ;(globalThis as { __orkestSeenStates?: string[] }).__orkestSeenStates = seen
          new MutationObserver(() => {
            for (const el of Array.from(document.querySelectorAll('[data-list-state],[data-timeline-state]'))) {
              const v = `${el.hasAttribute('data-list-state') ? 'list' : 'timeline'}:${el.getAttribute('data-list-state') ?? el.getAttribute('data-timeline-state')}`
              if (!seen.includes(v)) seen.push(v)
            }
          }).observe(document, { subtree: true, childList: true, attributes: true })
        })
        await page.goto(d.url)
        await page.click('[data-rail-item="task"]', { timeout: 30_000 })
        await page.waitForSelector('[data-orkest-workbench]')
        await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
        return page
      },
    }
  })
  after(async () => {
    await browser?.close()
    if (dsh !== undefined) {
      if (process.env.ORKEST_E2E_KEEP_LOG === '1') console.log(dsh.log())
      await dsh.stop()
    }
  })
  return holder
}

/**
 * 建一个空任务（不派工）并打开它的 Room：经 Web 网关直调 `orkestTasks.createTask`（F033 T055，见 `remote.ts`），
 * 再点左栏里推送出来的那一行（= `store.select`，与界面建完后的选中同一入口）。新建任务弹窗的旅程由专门的 spec 覆盖。
 */
export async function newTask(page: Page, goal: string, projectId?: string): Promise<void> {
  const { task } = await createTaskDirect(page, goal, projectId)
  await page.locator(`[data-task-row="${task.task_id}"]`).click()
  await page.waitForSelector(`[data-task-title]:has-text("${goal.slice(0, 20)}")`)
}

/** 还原升级前保存的任务内草稿，然后通过现有入口打开。 */
export async function resumeTaskRoomDraft(page: Page): Promise<void> {
  const row = page.locator('[data-task-row][aria-current="true"]')
  await row.waitFor()
  const id = await row.getAttribute('data-task-row')
  assert.ok(id)
  await page.evaluate(taskId => localStorage.setItem(`orkest:new-entry:in-task:${taskId}`, '待续写的任务草稿'), id)
  await page.locator('[data-tab="overview"]').click()
  await page.locator('[data-tab="room"]').click()
  await page.locator('[data-room-continue]').click()
  await page.locator('[data-room-draft-note]').waitFor()
}

/** 在已有独立会话时从列表新建；首次进入可能已打开草稿。 */
export async function openSoloDraft(page: Page): Promise<void> {
  const surface = page.locator('[data-threads-surface]')
  await surface.waitFor()
  if (await surface.getAttribute('data-threads-category') !== 'solo') await page.locator('[data-threads-tab="solo"]').click()
  const draft = page.locator('[data-new-entry-card][data-new-entry-context="room"]')
  const button = page.locator('[data-threads-new]')
  await draft.or(button).first().waitFor()
  if (!await draft.isVisible()) await button.click()
  await draft.waitFor()
}

/**
 * @ 选择第一层里「按前缀选默认变体」的锚点（BUG-20261017004 两级菜单）：没有深度可选的模型与已有成员是可选项本身
 * （`data-mention-option`），有深度子菜单的模型行带 `data-mention-model` = 它默认变体的 key。
 */
export const mentionDefaults = (keyPrefix: string): string => `[data-mention-option^="${keyPrefix}"]:not([data-effort]), [data-mention-model^="${keyPrefix}"]`

/** @ 选择已打开时，按前缀列出第一层可选的默认变体 key（成员 / 模型默认深度）。 */
export async function mentionKeysOf(page: Page, keyPrefix: string, minimum = 0): Promise<string[]> {
  const options = page.locator(mentionDefaults(keyPrefix))
  if (minimum > 0) await options.nth(minimum - 1).waitFor({ timeout: 10_000 })
  return options.evaluateAll(els => els.map(e => e.getAttribute('data-mention-option') ?? e.getAttribute('data-mention-model') ?? ''))
}

/** 在 @ 选择里点一个目标：`c:<executorId>` 前缀选组合（模型的默认深度），`p:` 前缀选已有成员。 */
export async function mention(page: Page, keyPrefix: string): Promise<void> {
  if (await page.locator(`[data-mention-chip^="${keyPrefix}"]`).count() > 0) return
  await page.click('[data-mention-picker]')
  // BUG-20261017004：有深度子菜单的模型先点模型行展开，再点子菜单里的「默认」（= 该模型的默认变体）。
  const first = page.locator(mentionDefaults(keyPrefix)).first()
  await first.waitFor({ timeout: 30_000 })
  const model = await first.getAttribute('data-mention-model')
  await first.click()
  if (model !== null) await page.locator(`[data-mention-option="${model}"]`).click()
}

/** @ 若干目标并发送；返回发送前时间线里已有的 Dispatch 行数。 */
export async function send(page: Page, body: string, targets: readonly string[]): Promise<number> {
  const before = await page.locator('[data-dispatch-row]').count()
  for (const t of targets) await mention(page, t)
  await page.fill('[data-orkest-composer-input]', body)
  await page.click('[data-send]')
  // BUG-20261115003：缺省行为是检视时，输入框等检视对象的预检到达才放行（F004-CODE-002 的发送闸，提示「稍候再发送」，被拦下的那次什么都没发）。
  // 刚结算完上一次派工就点发送会撞上它——像用户一样稍候再点，直到不再被这道闸拦下（最多 10 秒）。
  const pending = page.locator('[data-rejection="verify_subject_pending"]')
  for (let i = 0; i < 50 && await pending.count() > 0; i++) {
    await page.waitForTimeout(200)
    if (await pending.count() > 0) await page.click('[data-send]')
  }
  return before
}

/** 普通请求先展开摘要，红线请求和通知定位已展示完整操作。 */
export async function openApprovalDetails(card: Locator): Promise<void> {
  await card.waitFor({ timeout: 20_000 })
  const summary = card.locator('[data-approval-disclosure]:not([open]) > summary')
  if (await summary.isVisible()) await summary.click()
}

/** 有待处理动作时才显示卡片，后台核对不占正文行。 */
export const PENDING_APPROVAL_CARD = '[data-approval-card][data-approval-status="pending"]'

/**
 * 打开 dsh 设置弹窗（已开着就不动），返回弹窗。点竖栏底部的设置入口（`[data-rail-settings]` 里渲染的 `sidebar.settings`）：
 * dsh 0.2.2 的入口是账号启动器（ui-settings-account `AccountMenu`，`aria-haspopup="menu"`），先弹账号菜单（Settings / Feedback / Sign in），
 * 设置从「Settings / 设置」菜单项进；0.2.1 的入口（ui-settings-general 的 fallback，`aria-haspopup="dialog"`）直接打开设置。
 */
export async function openDshSettings(page: Page): Promise<Locator> {
  const dialog = page.locator('[role="dialog"]')
  if (await dialog.count() === 0) {
    const trigger = page.locator('[data-rail-settings] button').first()
    await trigger.click()
    if (await trigger.getAttribute('aria-haspopup') === 'menu') await page.getByRole('menuitem', { name: /^(?:Settings|设置)$/u }).click({ timeout: 10_000 })
  }
  await dialog.waitFor({ timeout: 10_000 })
  return dialog
}

/** 最新一条 Dispatch 行（按时间线顺序最后一条）。 */
export function lastDispatch(page: Page) {
  return page.locator('[data-dispatch-row]').last()
}

/** 从回复头唯一的「过程」进入对应派工，兼容任务侧栏、窄屏抽屉和会话面。 */
export async function openMemberProcess(row: Locator) {
  const id = await row.getAttribute('data-dispatch-row')
  const header = row.locator('[data-member-reply-header]').last()
  await header.locator('.reply-timing > time + [data-room-view="ProcessButton"]').click()
  if (await row.locator('[data-tool-events], [data-context-given]').count()) throw new Error('时间线重复渲染了过程或上下文')
  const panel = row.page().locator('[data-trajectory-panel], [data-room-process]').filter({
    has: row.page().locator(`[data-process-records="${id}"]`),
  })
  await panel.locator('[data-context-given]').waitFor()
  return panel
}

/** 通过输入框的浮动行为菜单切换。检视自动展开上下文与派工预览面板。 */
export async function pickMode(page: Page, mode: 'discuss' | 'plan' | 'implement' | 'verify' | 'rework' | 'research'): Promise<void> {
  if (await page.locator(`[data-mode-choice="${mode}"]`).count() === 0) await page.click('[data-mode-button]')
  await page.click(`[data-mode-choice="${mode}"]`)
}

export async function fillRecommendation(page: Page, dispatchId: string): Promise<void> {
  await page.locator(`[data-recommendation-row="${dispatchId}"]`).getByRole('button', { name: /^(填入草稿|放进输入框)$/u }).click()
}

/**
 * F033 T059：停止在发送键位置（在飞区已撤掉）。没 @ 任何人且输入框为空时，发送键是「■ 停止」并弹出在跑成员列表；
 * 选第 `nth` 个（缺省第一个）。
 */
export async function stopViaComposer(page: Page, nth = 0): Promise<void> {
  await page.fill('[data-orkest-composer-input]', '')
  while (await page.locator('[data-mention-chip] button').count() > 0) await page.locator('[data-mention-chip] button').first().click()
  await page.locator('[data-send-key="stop_menu"]').click()
  await page.locator('[data-stop-option]').nth(nth).click()
}

/** 清空正文和全部显式收件人。会话若有主理人，空白输入仍以主理人为默认接话者。 */
export async function clearComposer(page: Page): Promise<void> {
  while (await page.locator('[data-mention-chip] button').count() > 0) await page.locator('[data-mention-chip] button').first().click()
  await page.fill('[data-orkest-composer-input]', '')
}


/**
 * 新建一个空白 dsh 原生会话：经网关直调上游 `session/create`（不经界面——会话面不再提供原生会话新建，BUG-20261025001），
 * **挂在 dsh 的默认工作区下**（与用户在 dsh 界面里新建会话同一归属）。空白会话只在被选中时才出现在会话面列表里。返回会话 id。
 *
 * BUG-20261107001：不带工作区时 dsh 用进程的当前目录作 cwd，会话不属于任何工作区——重启前靠内存里的活会话列得出，
 * 重启后 dsh 按工作区重建成员关系，它就从会话面消失（置顶记录还在也找不到）。
 */
export async function createBlankNativeSession(page: Page, workspaceId?: string): Promise<string> {
  // F046 T904：`workspaceId` 显式给出时建在该工作区（如主机终端专用工作区），缺省仍是 dsh 默认工作区。
  const target = workspaceId ?? (await callRemote<{ workspace: { workspaceId: string } } | undefined>(page, 'workspace/initializeDefault', {}))?.workspace.workspaceId
  if (target === undefined) throw new Error('dsh 没有默认工作区：无法在工作区下新建原生会话')
  const { sessionId } = await callRemote<{ sessionId: string }>(page, 'session/create', { request: { workspaceId: target } })
  return sessionId
}

/**
 * F046 T904：按目录登记（或幂等取回）一个 dsh 工作区（上游 `workspace/create`，目录须已存在，否则 `workspace/invalid-path`）。返回工作区 id。
 */
export async function registerWorkspace(page: Page, path: string): Promise<string> {
  const { workspace } = await callRemote<{ workspace: { workspaceId: string } }>(page, 'workspace/create', { request: { path } })
  return workspace.workspaceId
}

/**
 * 新建一个 dsh 原生会话并发出第一句（上游 `session/create` + `session/prompt`，见 `createBlankNativeSession`），
 * 等它出现在会话面列表里（有了第一句才不是空白会话）再返回。返回会话 id。需要已在会话面「独立」档。
 *
 * F046 T904：`workspaceId` 指定会话所在的工作区；`listed: false` 表示预期它**不**进会话面（如主机终端专用工作区，FR-006），
 * 此时不等列表行、发完第一句即返回（是否真的不列由调用方断言）。
 */
export async function createNativeSession(page: Page, text: string, options: { readonly workspaceId?: string; readonly listed?: boolean } = {}): Promise<string> {
  const id = await createBlankNativeSession(page, options.workspaceId)
  await callRemote(page, 'session/prompt', { request: { requestId: randomUUID(), sessionId: id, mode: 'queue', content: [{ type: 'text', text }] } })
  if (options.listed !== false) await page.locator(`[data-native-row="${id}"]`).waitFor({ timeout: 20_000 })
  return id
}

/** 在会话面点开一个已列出的原生会话，等右侧对话视图出来。 */
export async function openNativeSession(page: Page, id: string): Promise<void> {
  await page.locator(`[data-native-row="${id}"]`).click()
  await page.locator(`[data-native-pane="${id}"]`).waitFor({ timeout: 20_000 })
}

/** BUG-20261017013：会话列表的行操作在行尾 `•••` 菜单里——打开某一行的菜单（置顶 / 归档在菜单项上）。 */
export async function openThreadMenu(page: Page, rowKey: string): Promise<void> {
  await page.locator(`[data-thread-menu-toggle="${rowKey}"]`).click()
}
