/**
 * F056 Phase 1 · T011 (`AC-005`, `AC-015`, `AC-016`, `AC-019`) —— 布局断点、浅深色主题、文案净度、点击命中与五项变异拦截基线。
 *
 * 覆盖：
 * 1. 冻结试点场景清单（`e2e/support/f056-visual-manifest.json`）与五项反向变异（位移 1px、字体变化、原生控件替代、透明层遮挡发送、删除必测场景）拦截验证；
 * 2. 标准 / 检视 / 专注三模式、净宽断点（679/680、939/940 与 767/768）缩窄再放宽恢复、任务四页签（概览/会话/验证/资源）与会话两页签；
 * 3. 1366×768 通知与发送共存命中检测（`elementFromPoint`），390×844 原比例输入框净宽 ≥ 240px 且输入两行中文可发送；
 * 4. 浅色 / 深色模式通过宿主「外观」切换，保持当前会话与草稿，跨页与刷新保留；键盘焦点与无评审术语/内部编号混入。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { Page } from 'playwright'

import { newTask, openDshSettings, SKIP, useEnv } from './support/orkest.ts'
import { callRemote } from './support/remote.ts'
import { startDsh } from './support/dsh.ts'
import { roomDesignEntry, roomDesignHost, seedDesign } from './support/room-design/seed.ts'
import { createProjectPair, createProjectChat, createDualProjectFixture, seedEvidenceAndVersionsFixture, F056_SELECTORS, triggerApprovalPair, waitActionInboxApprovals } from './support/workbench-f056.ts'
import { fullCombo, installNotifyEnv, ofDispatch, sendDirect, setFocus, waitNotifyReady, waitRecords } from './support/notify.ts'
import { checkTaskListing, seedTaskListing } from './support/f056-task-list.ts'
import { renderDesignReference } from './support/f056-design-reference.ts'
import { archiveReactPages, reactBaselineDifferences, reactSnapshot } from './support/f056-react-archive.ts'
import type { ApprovedReactSnapshot } from './support/f056-react-archive.ts'
import { captureF056VisualScenario, sampleCenterHit, type VisualSceneCapture } from './support/f056-visual-capture.ts'
import { sha256Hex, compareVisualCapture, decodePng, verifyVisualSuite } from './support/f056-visual-verifier.ts'
import type { VisualManifest, VisualScenarioSpec } from './support/f056-visual-verifier.ts'

const MANIFEST_PATH = fileURLToPath(new URL('./support/f056-visual-manifest.json', import.meta.url))
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as VisualManifest
// 本测试进程启动的 Chromium 和 dsh 都采用视觉清单时区。
if (SKIP === undefined) process.env.TZ = manifest.environment!.timezone

const env = useEnv({ notify: true })
const visualConfig = { taskDefaults: { showKey: true, defaultTier: 'standard' }, notify: true, evidence: true, artifact: true, processEnv: {
  ORKEST_VISUAL_EPOCH: manifest.environment!.clock,
  NODE_OPTIONS: '--import=' + new URL('./support/f056-visual-clock.mjs', import.meta.url).href,
} } as const
const visual = useEnv({ ...visualConfig, ...roomDesignEntry }, manifest.environment!.browserArgs)
const settings = useEnv({ ...visualConfig, processEnv: { ...visualConfig.processEnv, ORKEST_VISUAL_RUNTIME: '1' } }, manifest.environment!.browserArgs)
const cleanups: (() => void)[] = []
after(() => { for (const fn of cleanups) fn() })

/** 向隔离宿主发布下一段业务时间，等待中的样本步骤仍走真实超时。 */
function fixtureSteps(root: string): () => void {
  const path = join(root, 'f056-clock-step')
  const pending = path + '.tmp'
  let step = 0
  return () => {
    writeFileSync(pending, String(++step))
    renameSync(pending, path)
  }
}

/** 命中检测断言：元素中心点必须命中自身或其后代（拦截透明遮罩、通知条覆盖发送键）。 */
async function assertCenterHit(page: Page, selector: string, label: string): Promise<void> {
  const hit = await sampleCenterHit(page, selector, label)
  assert.ok(hit.width > 0 && hit.height > 0, `${label} 尺寸为空`)
  assert.equal(hit.inside, true, `${label} 中心点被遮挡（实际命中 ${String(hit.hitTag)}）`)
}

test('T011-1 (AC-019): React 定稿、两轮正式入口、五项反向变异与 HTML 归档', { skip: SKIP }, async t => {
  const config = manifest.environment!
  assert.equal(visual.current.browser.version(), config.browser)
  for (const [family, digest] of Object.entries(config.fonts)) {
    const file = execFileSync('fc-match', ['-f', '%{file}', family], { encoding: 'utf8' })
    assert.equal(sha256Hex(readFileSync(file)), digest, '字体不符 ' + family)
  }
  // 路径是项目页可见数据。独占创建，拒绝借用或清理已存在目录。
  const root = '/var/tmp/orkest-f056-visual-v2'
  mkdirSync(root, { mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true }))
  const seed = await visual.current.open({ locale: config.locale, beforeGoto: p => installNotifyEnv(p, { permission: 'default' }) })
  await waitNotifyReady(seed)
  await setFocus(seed, false)
  const advanceClock = fixtureSteps(visual.current.dsh.root)
  advanceClock()
  const { projectA, projectB } = await createProjectPair(seed, root, 'visual', true)
  const comboRef = await fullCombo(seed)
  const { taskA, taskB } = await seedTaskListing(seed, {
    projectA: projectA.project_id,
    projectB: projectB.project_id,
    async onDraft(roomId) {
      for (const label of ['同步记录', '读取草稿', '加载会话', '更新列表', '生成摘要', '保存同步结果', '生成发布记录']) {
        advanceClock()
        const sent = await sendDirect(seed, roomId, '[fail] ' + label, { comboRef })
        await waitRecords(visual.current.dsh.root, ofDispatch(sent.dispatchId))
      }
    },
  }, advanceClock)
  advanceClock()
  await createProjectChat(seed, undefined, '排查本地构建缓存')
  await visual.current.dsh.setControl({ scriptedTurn: {
    markers: '',
    answer: '固定间隔容易导致大量回调同时重试。建议使用指数退避并加随机抖动，按业务单号去重。还需根据回调时限确定重试次数上限。',
  } })
  advanceClock()
  const soloRoomA = await createProjectChat(seed, projectA, '对比固定间隔和指数退避，哪种更适合支付回调？')
  await visual.current.dsh.setControl({ scriptedTurn: undefined })
  await callRemote(seed, 'orkestRooms/renameRoom', { input: { roomId: soloRoomA, title: '支付回调的重试策略' } })
  const fx = { projectA, taskA, taskB, soloRoomA }
  await seedEvidenceAndVersionsFixture(seed, taskA.taskId, taskA.roomId, scriptedTurn => {
    if (scriptedTurn) advanceClock()
    return visual.current.dsh.setControl({ scriptedTurn })
  })
  advanceClock()
  await visual.current.dsh.setControl({ approvalCommands: ['运行支付模块集成测试', '读取支付网关日志'] })
  try {
    await sendDirect(seed, taskA.roomId, '核对支付模块集成测试与支付网关日志。', { comboRef })
    await waitActionInboxApprovals(seed, taskA.roomId, 2)
  } finally {
    await visual.current.dsh.setControl({ approvalCommands: undefined })
  }
  // 只在隔离宿主中标记旧记录，保留最新三条未读，待处理请求仍由真实派工产生。
  await waitRecords(visual.current.dsh.root, r => r.room_id === taskA.roomId && r.code === 'waiting_approval')
  // seq 只在同一来源内递增，跨来源的顺序以收件箱投影为准。
  await seed.click('[data-ntf-bell]')
  await seed.locator('[data-ntf-row] [data-notify-request]').first().waitFor()
  const ids = await seed.locator('[data-ntf-mark]').evaluateAll(nodes => nodes.slice(3).map(el => el.getAttribute('data-ntf-mark')!))
  assert.ok(ids.length > 0)
  await callRemote(seed, 'orkestNotify/markRead', { input: { ids, via: 'mark' } })
  await seed.locator('[data-ntf-bell][data-ntf-unread="3"]').waitFor()
  await seed.close()
  const open = async (host = visual, colorScheme: 'dark' | 'light' = 'dark') => {
    const page = await host.current.open({ locale: config.locale, beforeGoto: async p => {
      if (host === visual) await installNotifyEnv(p, { permission: 'granted' })
      await p.emulateMedia({ colorScheme })
      await p.clock.setFixedTime(new Date(config.clock))
      await p.setViewportSize({ width: 1440, height: 900 })
      p.setDefaultTimeout(12000)
    } })
    assert.deepEqual(await page.evaluate(() => [navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone, devicePixelRatio]),
      [config.locale, config.timezone, config.dpr])
    return page
  }
  // 七个会话场景复用设计预览的服务夹具，其他页面保留交付和验证记录。
  const roomDsh = await startDsh({
    ...roomDesignHost, ...roomDesignEntry, processEnv: { ...visualConfig.processEnv, ...roomDesignHost.processEnv },
  })
  t.after(() => roomDsh.stop())
  const roomTask = await seedDesign(visual.current.browser, roomDsh, fixtureSteps(roomDsh.root))
  const roomFx = { ...fx, taskA: roomTask }
  const openRoom = async (colorScheme: 'dark' | 'light') => {
    const page = await visual.current.browser.newPage({
      colorScheme, locale: config.locale, timezoneId: config.timezone,
      deviceScaleFactor: config.dpr, viewport: { width: 1440, height: 900 },
    })
    try {
      await installNotifyEnv(page, { permission: 'granted' })
      await page.clock.setFixedTime(new Date(config.clock))
      page.setDefaultTimeout(12000)
      await page.goto(roomDsh.url)
      return page
    } catch (error) {
      await page.close()
      throw error
    }
  }
  async function openDesign(spec: VisualScenarioSpec, hostUrl: string, roomId: string | undefined) {
    const url = new URL(hostUrl)
    const page = await visual.current.browser.newPage({
      colorScheme: spec.theme, locale: config.locale, timezoneId: config.timezone,
      deviceScaleFactor: config.dpr, viewport: { width: 1440, height: 900 },
    })
    try {
      await installNotifyEnv(page, { permission: 'granted' })
      await page.clock.setFixedTime(new Date(config.clock))
      page.setDefaultTimeout(12000)
      if (roomId) {
        url.hash = new URLSearchParams({ room: roomId }).toString()
        await page.addInitScript(() => {
          window.addEventListener('orkest-design-room-opened', event => {
            document.documentElement.dataset.designRoom = (event as CustomEvent<string>).detail
          })
        })
      }
      await page.goto(url.href)
      if (roomId) await page.waitForFunction(id => document.documentElement.dataset.designRoom === id, roomId)
      else await page.click('[data-rail-item="task"]')
      return page
    } catch (error) {
      await page.close()
      throw error
    }
  }
  const settingsSeed = await open(settings)
  try { await seedTaskListing(settingsSeed, undefined, fixtureSteps(settings.current.dsh.root)) } finally { await settingsSeed.close() }
  const shots = process.env.ORKEST_E2E_SHOTS
  const windows = shots && join(shots, 'window')
  if (windows) mkdirSync(windows, { recursive: true })
  const collect = async (round: 'design' | 1 | 2) => {
    const captures = new Map<string, VisualSceneCapture>()
    const errors: Error[] = []
    for (const spec of manifest.scenarios) {
      // 检查时刻来自真实服务。各轮从相同的进程时钟原点重新探测，不复用上一轮的热缓存。
      if (spec.surface === 'runtime') await settings.current.dsh.restart()
      const room = spec.surface === 'task-room'
      const fixture = room ? roomFx : fx
      const host = spec.surface === 'settings' || spec.surface === 'runtime' ? settings : visual
      const designRoom = spec.surface.startsWith('task-') || spec.surface.startsWith('project-')
        ? fixture.taskA.roomId : spec.surface.startsWith('threads-') ? fixture.soloRoomA : undefined
      let page: Page | undefined
      try {
        page = round === 'design'
          ? await openDesign(spec, room ? roomDsh.url : host.current.dsh.url, designRoom)
          : room ? await openRoom(spec.theme) : await open(host, spec.theme)
        if (spec.surface === 'settings' || spec.surface === 'task-new') await checkTaskListing(page)
        const cap = await captureF056VisualScenario(page, spec, fixture, round === 'design' ? 'design' : 'workbench')
        assert.equal(decodePng(cap.png).width, spec.netWidth, spec.id + ' 实测净宽与清单不符')
        captures.set(spec.id, cap)
        const fullSize = decodePng(cap.windowPng)
        assert.deepEqual({ width: fullSize.width, height: fullSize.height }, spec.viewport, spec.id + ' 整窗尺寸与清单不符')
        if (shots && windows) {
          writeFileSync(join(shots, `${round}-${spec.id}.png`), cap.png)
          writeFileSync(join(windows, `${round}-${spec.id}.png`), cap.windowPng)
        }
      } catch (cause) {
        errors.push(new Error(`${round} · ${spec.id}`, { cause }))
        if (shots && page) await page.screenshot({ path: `${shots}/failed-${round}-${spec.id}.png` })
      } finally { await page?.close() }
    }
    if (errors.length) throw new AggregateError(errors, `${round} · ${errors.length} 个场景采集失败`)
    return captures
  }
  const design = await collect('design')
  const captures = await collect(1)
  const second = await collect(2)
  const archiveDir = process.env.ORKEST_F056_ARCHIVE_DIR ?? '.local/f056/archives'
  let evidenceDir = shots
  const diagnosticsIn = (folder: string) => () => {
    if (evidenceDir === undefined) {
      mkdirSync(archiveDir, { recursive: true })
      evidenceDir = mkdtempSync(join(archiveDir, 'visual-diff-'))
      t.diagnostic('整窗验收失败证据：' + evidenceDir)
    }
    return join(evidenceDir, folder)
  }
  const unstable = manifest.scenarios.flatMap(({ id }) =>
    compareVisualCapture(captures.get(id)!, second.get(id)!, diagnosticsIn('repeat-diff')))
  const full = (capture: VisualSceneCapture) => ({ ...capture, png: capture.windowPng })
  const compareToDesign = (current: ReadonlyMap<string, VisualSceneCapture>, folder: string) => manifest.scenarios.flatMap(({ id }) => {
    const expected = design.get(id)!
    const actual = current.get(id)!
    return [
      ...compareVisualCapture(expected, actual, diagnosticsIn(folder + '/workspace')),
      ...compareVisualCapture(full(expected), full(actual), diagnosticsIn(folder)),
    ]
  })
  const shared = compareToDesign(captures, 'shared-diff')
  const sharedRepeat = compareToDesign(second, 'shared-diff-repeat')
  t.diagnostic('两轮实装净宽均符合清单，重复采集差异 ' + JSON.stringify(unstable))
  t.diagnostic('共享设计入口与正式入口差异 ' + JSON.stringify(shared))

  // 五个反例分别触发对应检查，撤销后恢复真实工作面。
  const pilotSpec = manifest.scenarios[0]!
  const page = await openRoom(pilotSpec.theme)
  t.after(() => page.close())
  const sample = () => captureF056VisualScenario(page, pilotSpec, roomFx)
  const before = await sample()
  const checkChange = async (kind: string) => {
    const changes = compareVisualCapture(before, await sample())
    assert.ok(changes.some(f => f.kind === kind), '未识别实装变异 ' + kind)
  }

  // 变异 1：按钮位移 1px → 像素差异 > allowedDiffPixels (0)
  await page.locator('[data-send]').first().evaluate(el => { (el as HTMLElement).style.transform = 'translateX(1px)' })
  await checkChange('pixel_diff')
  await page.locator('[data-send]').first().evaluate(el => { (el as HTMLElement).style.transform = '' })

  // 变异 2：换错字体 → font_mismatch + pixel_diff
  const rootNode = page.locator(pilotSpec.captureRegion).first()
  const originalFont = await rootNode.evaluate(el => (el as HTMLElement).style.fontFamily)
  await rootNode.evaluate(el => { (el as HTMLElement).style.fontFamily = 'serif' })
  try { await checkChange('font_mismatch') } finally {
    await rootNode.evaluate((el, font) => { (el as HTMLElement).style.fontFamily = font }, originalFont)
  }

  // 变异 3：注入原生 <select> 替代宿主控件 → native_select_leak
  await page.evaluate(() => {
    const sel = document.createElement('select')
    sel.setAttribute('data-project-scope', '')
    document.querySelector('[data-orkest-workbench]')?.appendChild(sel)
  })
  await checkChange('native_select_leak')
  await page.evaluate(() => { document.querySelector('[data-orkest-workbench] select[data-project-scope]')?.remove() })

  // 变异 4：透明层遮挡发送按钮 → hit_blocked
  await page.evaluate(() => {
    const shield = document.createElement('div')
    shield.setAttribute('data-mutation-shield', 'true')
    shield.style.cssText = 'position:fixed;inset:0;z-index:99999;background:transparent;pointer-events:auto;'
    document.body.appendChild(shield)
  })
  await checkChange('hit_blocked')
  await page.evaluate(() => { document.querySelector('[data-mutation-shield]')?.remove() })

  // 变异 5：真实从 manifest.scenarios 删除必测场景 task-room-focus-1440-dark → 独立集合校验必判红
  const mutatedManifest: VisualManifest = {
    ...manifest,
    scenarios: manifest.scenarios.filter(s => s.id !== 'task-room-focus-1440-dark'),
  }
  assert.throws(() => reactSnapshot(mutatedManifest, captures), /F056 必测场景缺失或重复/u)

  const recovered = await sample()
  assert.deepEqual(compareVisualCapture(before, recovered), [], '撤除变异后没有恢复')
  t.diagnostic('五项变异均已独立检出，撤除后实装恢复零差异')

  const approved = JSON.parse(readFileSync(new URL('./support/f056-react-baseline.json', import.meta.url), 'utf8')) as ApprovedReactSnapshot
  const snapshot = reactSnapshot(manifest, captures)
  const changed = reactBaselineDifferences(approved, snapshot)
  const historical = process.env.ORKEST_F056_LEGACY === '1' ? (() => {
    const reference = mkdtempSync(join(tmpdir(), 'orkest-f056-reference-'))
    t.after(() => rmSync(reference, { recursive: true }))
    return verifyVisualSuite(manifest, renderDesignReference(reference), captures, shots)
  })() : undefined
  if (evidenceDir) {
    const designDigest = Object.fromEntries([...design].map(([id, capture]) => [id, sha256Hex(capture.windowPng)]))
    writeFileSync(join(evidenceDir, 'report.json'), JSON.stringify({
      manifestDigest: sha256Hex(Buffer.from(JSON.stringify(manifest))),
      designDigest, unstable, shared, sharedRepeat, snapshot, changed, ...(historical && { historical }),
    }, null, 2))
  }
  assert.deepEqual(unstable, [], '两轮实装截图不稳定')
  assert.deepEqual(shared, [], '共享设计入口与正式入口存在视觉差异')
  assert.deepEqual(sharedRepeat, [], '第二轮正式入口与共享设计入口存在视觉差异')
  t.diagnostic('正式 React 页面已归档：' + archiveReactPages(archiveDir, manifest, captures, snapshot, changed))
  // 允许导出有意变更的候选供审核，正式检查仍校验冻结的像素，不回写基准。
  if (process.env.ORKEST_F056_ARCHIVE_ONLY !== '1') {
    assert.deepEqual(changed, [], '实装与已确认的 React 基准存在差异，见 HTML 归档')
  }
})

test('T011-2 (AC-005): 标准/检视/专注三模式、净宽断点缩窄再放宽恢复与页签命名（概览/会话/验证/资源）', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await page.setViewportSize({ width: 1440, height: 900 })
  await newTask(page, 'T011-三模式与断点任务')

  // 任务四页签顺序为 概览 / 会话 / 验证 / 资源，无新增过程页签
  const tabLabels = await page.locator('[data-tab]').evaluateAll(els => els.map(e => e.textContent?.replace(/\s*\d+\s*$/u, '').trim()))
  assert.deepEqual(tabLabels, ['概览', '会话', '验证', '资源'])

  // 默认标准模式，切换到检视并固定，再缩窄至 <680 后恢复 1440，显式偏好保持检视
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'standard')
  await page.click(F056_SELECTORS.layoutMode('inspect'))
  await page.click(F056_SELECTORS.layoutPinToggle)
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'inspect')

  await page.setViewportSize({ width: 679, height: 844 })
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'inspect', '窄窗临时收起的栏位在空间恢复后须还原检视偏好')

  // 切到专注模式仅保留正文与退出入口，退出专注恢复检视
  await page.click(F056_SELECTORS.layoutMode('focus'))
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'focus')
  await page.click(F056_SELECTORS.layoutFocusExit)
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'inspect')

  // 刷新后保留显式检视偏好
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  assert.equal(await page.locator(F056_SELECTORS.layoutCurrent).getAttribute('data-layout-current'), 'inspect')
  await page.close()
})

test('T011-3 (AC-016): 1366×768 通知不遮发送键、390×844 输入区净宽 ≥240px 且可输入两行中文发送', { skip: SKIP }, async () => {
  const page = await env.current.open()
  const fx = await createDualProjectFixture(page, 't011-3')
  cleanups.push(() => { fx.cleanup() })

  // 1366×768：通知出现时发送按钮中心仍可命中
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator(`[data-task-row="${fx.taskA.taskId}"]`).click()
  await triggerApprovalPair(page, fx.taskB.roomId, '1366 通知共存测试')
  await waitActionInboxApprovals(page, fx.taskB.roomId, 1)
  await assertCenterHit(page, '[data-send]', '1366×768 发送按钮')

  // 390×844：输入区可编辑净宽 ≥ 240px，输入两行中文后仍可命中发送
  await page.setViewportSize({ width: 390, height: 844 })
  const input = page.locator('[data-orkest-composer-input]')
  // 原输入框在视口缩窄前就可见，等 ResizeObserver 触发任务列表切换为抽屉后再量宽。
  await page.locator('[data-task-header] [data-list-drawer-open]').waitFor({ timeout: 10_000 })
  const box = await input.boundingBox()
  assert.ok(box !== null && box.width >= 240, `390×844 输入区净宽应 ≥ 240px，实际 ${String(box?.width)}`)
  await input.fill('第一行中文验证输入宽度\n第二行中文确认光标可见并可发送')
  await assertCenterHit(page, '[data-send]', '390×844 发送按钮')
  await page.close()
})

test('T011-4 (AC-015, AC-016): 浅色/深色主题双向切换通过宿主持久化保留，保留会话与草稿，无设计评审批注混入', { skip: SKIP }, async () => {
  const page = await env.current.open()
  await newTask(page, 'T011-主题切换任务')
  const draftText = '主题切换期间必须保留的未发送草稿'
  await page.fill('[data-orkest-composer-input]', draftText)

  // 1. 打开宿主设置先切到浅色模式，关闭设置后会话对象与草稿不变
  let dialog = await openDshSettings(page)
  let themeSelect = dialog.locator(F056_SELECTORS.themeSelect)
  await themeSelect.waitFor({ timeout: 10_000 })
  await themeSelect.selectOption('light')
  await page.keyboard.press('Escape')

  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.getAttribute('data-color-scheme')), 'light')
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), false)
  assert.equal(await page.locator('[data-orkest-composer-input]').inputValue(), draftText, '切换浅色模式不得清空当前草稿')

  // 刷新后仍保持浅色
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.getAttribute('data-color-scheme')), 'light')
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), false)

  // 2. F056-CODE-028 双向回归：从浅色明确切到深色，等待异步回调后检查宿主标记与本地存储未被误清，刷新后保持深色
  dialog = await openDshSettings(page)
  themeSelect = dialog.locator(F056_SELECTORS.themeSelect)
  await themeSelect.waitFor({ timeout: 10_000 })
  await themeSelect.selectOption('dark')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(700)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.getAttribute('data-color-scheme')), 'dark')
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), true)

  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.getAttribute('data-color-scheme')), 'dark', '浅切深刷新后必须保持深色，绝不还原浅色')
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), true, '浅切深刷新后 body[data-ds-dark-theme] 必须保留')

  // 3. 深色再切回浅色并刷新，确认反向同样持久保留
  dialog = await openDshSettings(page)
  themeSelect = dialog.locator(F056_SELECTORS.themeSelect)
  await themeSelect.waitFor({ timeout: 10_000 })
  await themeSelect.selectOption('light')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await page.reload()
  await page.waitForSelector('[data-orkest-workbench]')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.getAttribute('data-color-scheme')), 'light', '深切浅刷新后必须保持浅色')
  assert.equal(await page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme')), false)

  const visibleCopy = await page.locator('[data-orkest-workbench]').innerText()
  assert.doesNotMatch(visibleCopy, /\b(?:FR|DR|IR|UX|NFR|AC|US)-\d+\b|暂定稿|评审批注/u, '实装界面不得混入规格编号或评审批注')

  await page.close()
})
