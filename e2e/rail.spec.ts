/**
 * F033 T023 / FR-007 / UX-002 / AC-007 —— 竖栏照基线 VS-05：九项顺序与两类置灰文案；dsh 工作区浏览器不进竖栏与左栏，
 * 会话首页「添加工作区」仍在；插件区不含 Orkest 自己的工作面、每个插件入口都有可见内容（无图标的给带名字的兜底）；
 * 竖栏为 56px 收起轨道；设置以竖栏形态渲染。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { Page } from 'playwright'

import { createBlankNativeSession, lastDispatch, openDshSettings, send, SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'

const env = useEnv()

test('竖栏九项顺序与 v2.0 一致；范围外 5 项「暂未开放」；项目（F012）、运行时（F014）可用；点置灰项只提示不跳转', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const items = page.locator('[data-orkest-rail] [data-rail-item]')
  // F056（FR-001 / T016）：竖栏首位恢复「工作台 · 暂未开放」占位项（9 项分组顺序）。
  assert.deepEqual(await items.evaluateAll(els => els.map(e => e.getAttribute('data-rail-item'))), ['home', 'task', 'session', 'project', 'automation', 'memory', 'library', 'runtime', 'stats'])
  const titlesOf = (kind: string) => page.locator(`[data-rail-off="${kind}"]`).evaluateAll(els => els.map(e => e.getAttribute('title')))
  assert.deepEqual(await titlesOf('future_version'), ['工作台 · 暂未开放', '自动化 · 暂未开放', '记忆 · 暂未开放', '能力 · 暂未开放', '统计 · 暂未开放'])
  assert.equal(await page.locator('[data-rail-item="project"]').getAttribute('aria-disabled'), null, '项目已开放')
  // F056（FR-001 / T016）：三分组（常用 / 规划中 / 系统），规划中与系统组间用 data-rail-gap 分隔。
  const groups = (await page.locator('[data-rail-main] > *').evaluateAll(els => els.map(e => e.getAttribute('data-rail-group') ?? (e.hasAttribute('data-rail-gap') ? 'gap' : '')))).filter(Boolean)
  assert.deepEqual(groups, ['primary', 'planned', 'gap', 'system'])
  await page.click('[data-rail-item="automation"]', { force: true }) // aria-disabled：Playwright 视为不可点，用户仍能点到并看到提示
  assert.match(await page.locator('[data-rail-hint]').innerText(), /自动化 · 暂未开放/)
  assert.equal(await page.locator('[data-orkest-workbench]').isVisible(), true, '点置灰项不跳转')
  assert.equal(await page.locator('[data-rail-item="task"]').getAttribute('aria-current'), 'page')
  await page.close()
})

test('竖栏为 56px 收起轨道；设置以竖栏形态渲染；dsh 工作区浏览器不出现在竖栏与左栏', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const box = await page.locator('[data-orkest-rail]').boundingBox()
  assert.ok(box !== null && Math.round(box.width) === 56, `竖栏宽 56px（dsh 收起轨道），实际 ${box?.width}`)
  assert.equal(await page.locator('[data-orkest-rail] [title="Orkest"]').count(), 0)
  assert.ok(await page.locator('[data-task-titlebar] .brand img').isVisible())
  assert.equal(await page.locator('[data-rail-main] > :first-child').getAttribute('data-rail-group'), 'primary')
  assert.deepEqual(await page.locator('[data-rail-item="home"]').boundingBox(), { x: 5, y: 50, width: 45, height: 49 })
  assert.ok(await page.locator('[data-rail-settings] button').count() >= 1, '设置入口以竖栏形态渲染（sidebar.settings 有落点）')
  const settings = page.locator('[data-settings-face]')
  assert.equal(await settings.innerText(), '设置')
  assert.deepEqual(await page.locator('[data-rail-settings] button').first().boundingBox(), await settings.boundingBox())
  assert.equal((await settings.boundingBox())?.y, page.viewportSize()!.height - 57)
  const leftText = `${await page.locator('[data-orkest-rail]').innerText()}\n${await page.locator('[data-task-pane]').innerText()}`
  // dsh 工作区浏览器文案随界面语言变（日用中文、e2e 宿主英文），两种都查（T030 变异实测英文环境下只查中文会空过）。
  assert.doesNotMatch(leftText, /工作区|暂无会话|Workspaces|No sessions/, '竖栏与左栏不得出现 dsh 工作区浏览器的文案')
  await page.close()
})

test('插件区：不含 Orkest 自己的工作面；每个入口都有可见内容（有图标渲染图标，无图标渲染名字）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  assert.equal(await page.locator('[data-rail-plugin="orkest-workbench"]').count(), 0)
  for (const row of await page.locator('[data-rail-plugin]').all()) {
    const kind = await row.getAttribute('data-rail-plugin-icon')
    const box = await row.boundingBox()
    assert.ok(box !== null && box.height > 0, '插件入口可见')
    if (kind === 'fallback') assert.ok((await row.innerText()).trim().length > 0, '无图标的面板渲染带名字的兜底按钮')
    else assert.ok(await row.locator('svg, img, span, i').count() > 0, `${await row.getAttribute('data-rail-plugin')} 的图标座位不是空白`)
  }
  await page.close()
})

test('F033-CODE-023 / 032：在 dsh 设置里切换界面语言，插件区标签随之重算（dsh 插件管理入口 Plugins ⇄ 插件）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const plugins = page.locator('[data-rail-plugin="plugins"]')
  const titleOf = () => plugins.getAttribute('title')
  const before = await titleOf()
  assert.ok(before === 'Plugins' || before === '插件', `插件管理入口在插件区，实际标签 ${before}`)
  const [from, to] = before === 'Plugins' ? ['English', '中文'] as const : ['中文', 'English'] as const
  const switchLanguage = async (current: string, next: string): Promise<void> => {
    await openDshSettings(page)
    await page.locator(`button[aria-haspopup="menu"]:has-text("${current}")`).first().click({ timeout: 10_000 })
    await page.getByRole('menuitem', { name: next }).click()
    await page.keyboard.press('Escape')
  }
  try {
    await switchLanguage(from, to)
    const expected = to === '中文' ? '插件' : 'Plugins'
    await page.waitForFunction(t => document.querySelector('[data-rail-plugin="plugins"]')?.getAttribute('title') === t, expected, { timeout: 10_000 })
  } finally {
    // 语言偏好落在 profile 的用户设置里：切回去，不影响同 profile 的其它 spec。
    await switchLanguage(to, from).catch(() => {})
  }
  await page.waitForFunction(t => document.querySelector('[data-rail-plugin="plugins"]')?.getAttribute('title') === t, before, { timeout: 10_000 })
  await page.close()
})

/** 竖栏项的计算颜色与底色，以及同名 dsh 令牌在本页解析出的颜色（令牌不存在时解析为空串，断言即红）。 */
async function railColors(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const rail = document.querySelector('[data-orkest-rail]')!
    const probe = (v: string): string => {
      const el = document.createElement('span')
      el.style.color = `var(${v})`
      rail.append(el)
      const c = getComputedStyle(el).color
      el.remove()
      return getComputedStyle(rail).getPropertyValue(v).trim() === '' ? '' : c
    }
    const bg = (v: string): string => {
      const el = document.createElement('span')
      el.style.backgroundColor = `var(${v})`
      rail.append(el)
      const c = getComputedStyle(el).backgroundColor
      el.remove()
      return getComputedStyle(rail).getPropertyValue(v).trim() === '' ? '' : c
    }
    const of = (key: string) => getComputedStyle(document.querySelector(`[data-rail-item="${key}"]`)!)
    return {
      taskColor: of('task').color, taskBg: of('task').backgroundColor,
      sessionColor: of('session').color, sessionBg: of('session').backgroundColor,
      offColor: of('automation').color, // 运行时、项目已由 F014、F012 开放；范围外的仍置灰
      secondary: probe('--dsw-alias-label-secondary'), link: probe('--dsw-alias-link'), caption: probe('--dsw-alias-label-caption'),
      activeBg: bg('--dsw-specific-sidebar-nav-item-active-accent'),
    }
  })
}

test('BUG-20261025003：竖栏当前项是选中底 + 链接色，另一项是次级文字色、无底色；切换后对调；置灰项是说明色（以竖栏作用域的主题令牌为准）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-rail-item="task"][aria-current="page"]').waitFor({ timeout: 10_000 })
  await page.mouse.move(800, 400)   // 鼠标别停在竖栏上，免得悬停态干扰
  await page.waitForTimeout(300)    // 等颜色过渡（0.12s）结束
  const a = await railColors(page)
  for (const k of ['secondary', 'link', 'caption', 'activeBg'] as const) assert.notEqual(a[k], '', `dsh 主题里没有 ${k} 对应的令牌`)
  assert.equal(a.taskColor, a.link, '当前项（任务）是链接色')
  assert.equal(a.taskBg, a.activeBg, '当前项（任务）是侧栏选中底色')
  assert.equal(a.sessionColor, a.secondary, '另一项（会话）是次级文字色')
  assert.equal(a.sessionBg, 'rgba(0, 0, 0, 0)', '另一项（会话）没有底色')
  assert.equal(a.offColor, a.caption, '置灰项是说明色')
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-rail-item="session"][aria-current="page"]').waitFor({ timeout: 10_000 })
  await page.mouse.move(800, 400)
  await page.waitForTimeout(300)
  const b = await railColors(page)
  assert.equal(b.sessionColor, b.link, '切到会话后会话是链接色')
  assert.equal(b.sessionBg, b.activeBg)
  assert.equal(b.taskColor, b.secondary, '任务退回次级文字色')
  assert.equal(b.taskBg, 'rgba(0, 0, 0, 0)')
  await page.close()
})

test('BUG-20261025004：竖栏所有图标（固定项、插件区入口、底部设置）的中心在同一条竖线上', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.locator('[data-settings-face] svg').waitFor({ timeout: 10_000 })
  const centers = await page.evaluate(() => {
    const rail = document.querySelector('[data-orkest-rail]')!.getBoundingClientRect()
    const icons = document.querySelectorAll('[data-orkest-rail] :is([data-rail-item], [data-rail-plugin], [data-settings-face]) svg')
    return [...icons].map(svg => {
      const r = svg.getBoundingClientRect()
      const host = svg.closest('[data-rail-item], [data-rail-plugin], [data-rail-settings]')!
      return { key: host.getAttribute('data-rail-item') ?? host.getAttribute('data-rail-plugin') ?? 'settings', cx: Math.round(r.left + r.width / 2 - rail.left) }
    })
  })
  assert.ok(centers.some(c => c.key === 'settings'), '底部设置图标在')
  const task = centers.find(c => c.key === 'task')!.cx
  for (const c of centers) assert.ok(Math.abs(c.cx - task) <= 1, `${c.key} 图标中心 ${String(c.cx)}px，应与「任务」的 ${String(task)}px 对齐`)
  await page.close()
})

test('BUG-20261006002：打开即落在任务工作面，不需要点竖栏（env.open 会主动点「任务」，这里绕开它）', { skip: SKIP }, async () => {
  const page = await env.current.browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(env.current.dsh.url)
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  assert.equal(await page.locator('[data-rail-item="task"]').getAttribute('aria-current'), 'page')
  assert.equal(await page.locator('[data-rail-item="session"]').getAttribute('aria-current'), null)
  await page.close()
})

test('F011：会话 → Orkest 会话面（不再切到 dsh 会话页）；dsh 分类「在 dsh 会话页打开」后，会话首页「添加工作区」仍在（sidebar.workspaces 保留声明、嵌套 directoryFlow 座位存在）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  assert.equal(await page.locator('[data-rail-item="session"]').getAttribute('aria-current'), 'page')
  await page.click('[data-threads-tab="solo"]')
  await page.locator('[data-native-filter="ready"]').waitFor({ timeout: 15_000 })
  // 会话面不新建原生会话（BUG-20261025001）：经网关建一个空白原生会话；空白会话只在选中时列出，
  // 所以预置会话面记忆（`orkest:threads:v2`）把它设为「独立」档选中项，刷新后它在右侧打开。
  const blank = await createBlankNativeSession(page)
  await page.evaluate(id => { localStorage.setItem('orkest:threads:v2', JSON.stringify({ category: 'solo', selected: { solo: id }, archived: false })) }, blank)
  await page.reload()
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  await page.click('[data-rail-item="session"]')
  // F056 AC-001 / F056-CODE-019：主导航进入「会话」默认落新建页；预置的空白原生会话已列在左栏，点选后右侧打开。
  await page.locator(`[data-thread-row="${blank}"]`).click({ timeout: 15_000 })
  await page.locator(`[data-native-pane="${blank}"]`).waitFor({ timeout: 20_000 })
  await page.locator('[data-native-open-dsh]').click({ timeout: 20_000 })
  await page.locator('[data-orkest-workbench]').waitFor({ state: 'detached', timeout: 10_000 })
  // 「添加工作区」= 空白会话首页的工作区选择打开 directory-picker（它占的是嵌套座位 sidebar.workspaces.directoryFlow；
  // 竖栏不声明 sidebar.workspaces 时该座位不存在、入口静默消失）。dsh 会话区当前为英文文案；隔离 home 下 dsh 还会弹
  // 「Unable to create default workspace. Use Choose workspace…」提示条，按按钮角色定位，免得点到提示条文字。
  await page.getByRole('button', { name: /Choose workspace|选择工作区|^workspace$/ }).first().click({ timeout: 15_000 })
  // 已有工作区时它是下拉菜单，「Add workspace…」打开目录选择；一个工作区都没有时（经网关建的空白会话不挂工作区，
  // BUG-20261025001）直接打开目录选择。两种都经同一嵌套座位，断言的都是目录选择真的出来。
  const picker = page.getByText(/Select Workspace Directory|选择工作区目录/).first()
  const addWorkspace = page.getByText(/Add workspace|添加工作区/).first()
  await picker.or(addWorkspace).first().waitFor({ timeout: 10_000 })
  if (await addWorkspace.isVisible()) await addWorkspace.click()
  await picker.waitFor({ timeout: 10_000 })
  await page.close()
})

test('BUG-20261007004：浏览器存着上次在 dsh 会话页打开的成员会话——刷新后 dsh 恢复该会话也不顶掉任务工作面；点「会话」进 Orkest 会话面并停留', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const { room } = await createTaskDirect(page, `加载落点 ${String(Date.now())}`)
  await page.locator('[data-task-row]').first().click()
  await send(page, '回复一句就结束', ['c:e2e-full'])
  await lastDispatch(page).locator('[data-answer="complete"]').waitFor({ timeout: 20_000 })
  const view = await callRemote<{ executions: { executor_session_id: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId: room.room_id } })
  const sessionId = view.executions[0]?.executor_session_id
  assert.ok(sessionId !== undefined, '派工建出了成员会话')
  // 模拟用户此前在 dsh 原生会话页打开过这个成员会话（ui-workspace 持久化的当前选择）
  await page.evaluate(id => { localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id })) }, sessionId)
  await page.reload()
  await page.locator('[data-orkest-workbench]').waitFor({ timeout: 30_000 })
  await page.waitForTimeout(6_000) // dsh 在工作区与会话列表就绪后才做初始恢复
  assert.equal(await page.locator('[data-orkest-workbench]').isVisible(), true, '恢复会话后仍停在任务工作面')
  assert.equal(await page.locator('[data-rail-item="task"]').getAttribute('aria-current'), 'page')
  await page.click('[data-rail-item="session"]')
  await page.locator('[data-threads-surface]').waitFor({ timeout: 10_000 })
  await page.waitForTimeout(2_000)
  assert.equal(await page.locator('[data-threads-surface]').isVisible(), true, 'F011：「会话」是 Orkest 会话面，停留不被切走')
  assert.equal(await page.locator('[data-rail-item="session"]').getAttribute('aria-current'), 'page', '用户主动点「会话」：不被切回')
  await page.close()
})
