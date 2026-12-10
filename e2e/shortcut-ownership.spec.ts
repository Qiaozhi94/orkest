/** F038-CODE-041 / T029–T106: shipped dsh DOM/native adapters and public command registry. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newTask, SKIP, useEnv } from './support/orkest.ts'
import { openPlatform, pressCandidate, pressCommand, PROFILES } from './support/shortcut-platform.ts'
import type { ShortcutProbe } from './support/shortcut-platform.ts'
const env = useEnv()
const runs = (page: import('playwright').Page) => page.evaluate(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).runs)

for (const profile of PROFILES) test(`CODE-041 ${profile}: independent Orkest commands, original dsh commands, explicit ownership/modal guards and unload`, { skip: SKIP }, async () => {
  const page = await openPlatform(env.current, profile)
  try {
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service?.config.getSnapshot().status === 'ready')
    const baseline = await page.evaluate(() => {
      const probe = Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe
      return { profile: `${probe.service.runtime}:${probe.service.platform}`, rows: probe.service.catalog.getSnapshot(), fixed: probe.service.fixedCatalog.getSnapshot(), document: JSON.stringify(probe.service.config.getSnapshot().document) }
    })
    assert.equal(baseline.profile, profile)
    for (const [id, code] of [['orkest.new', 'Comma'], ['orkest.search', 'Period']]) {
      const row = baseline.rows.find(row => row.id === id)
      assert.ok(row, 'production must register both independent commands')
      assert.deepEqual(row.binding, { code, modifiers: [profile.endsWith('macos') ? 'shift' : 'control', profile.endsWith('macos') ? 'meta' : 'shift'] })
      assert.equal(row.issue, null); assert.deepEqual(row.conflicts, [])
    }
    for (const [button, id] of [['[data-task-new]', 'orkest.new'], ['[data-rail-search]', 'orkest.search']] as const) {
      const row = baseline.rows.find(row => row.id === id)!
      assert.equal(await page.locator(button).getAttribute('aria-keyshortcuts'), row.aria)
      assert.equal(await page.locator(button).getAttribute('title'), row.keys.includes('+') || row.keys.every((k: string) => k.length <= 1) ? row.keys.join('') : row.keys.join('+'), 'BUG-20261017009：悬停提示可读')
      // BUG-20261017009：键帽改用 dsh `ShortcutKeys` 分开画（innerText 会在键帽间插换行），比对 textContent。
      assert.equal(await page.locator(`${button} small`).textContent(), row.keys.join(''), 'visible keycaps match the actual catalog without extra separators')
    }
    await page.locator('[data-task-new]').focus()
    await pressCommand(page, profile, 'orkest.new')
    await page.locator('[data-new-entry-card][data-new-entry-context="task"]').waitFor({ timeout: 5000 })
    if (profile === 'desktop:windows' || profile === 'desktop:macos') await pressCommand(page, profile, 'orkest.new', true)
    else {
      // DOM repeat is a genuine second keydown while the physical key is held.
      const mod = profile.endsWith('macos') ? 'Meta' : 'Control'
      await page.keyboard.down(mod); await page.keyboard.down('Shift'); await page.keyboard.down(','); await page.keyboard.down(',')
      await page.keyboard.up(','); await page.keyboard.up('Shift'); await page.keyboard.up(mod)
    }
    // DOM path adds one initial nonrepeat gesture, native path sends repeat only.
    const newCount = profile === 'desktop:windows' || profile === 'desktop:macos' ? 1 : 2
    assert.equal((await runs(page))['orkest.new'], newCount)
    await page.locator('[data-new-entry-goal]').focus()
    await pressCommand(page, profile, 'orkest.search')
    await page.locator('[data-command-search]').waitFor({ timeout: 5000 })
    const searchOpenRuns = await runs(page)
    await pressCommand(page, profile, 'orkest.new'); await pressCommand(page, profile, 'orkest.search')
    assert.deepEqual(await runs(page), searchOpenRuns, 'actual search dialog blocks background shortcuts')
    await page.keyboard.press('Escape')
    await page.locator('[data-command-search]').waitFor({ state: 'detached' })
    assert.equal((await runs(page))['orkest.search'], 1)
    assert.equal((await runs(page))['session.new'] ?? 0, 0)
    assert.equal((await runs(page))['session.search'] ?? 0, 0)

    await page.locator('[data-rail-item="session"]').focus(); await page.keyboard.press('Enter')
    await page.locator('[data-threads-new]').focus()
    await pressCommand(page, profile, 'orkest.new')
    await page.locator('[data-new-entry-card][data-new-entry-context="room"]').waitFor({ timeout: 5000 })
    await page.locator('[data-new-entry-goal]').focus()
    await pressCommand(page, profile, 'orkest.search')
    await page.locator('[data-command-search]').waitFor({ timeout: 5000 })
    await page.keyboard.press('Escape'); await page.locator('[data-command-search]').waitFor({ state: 'detached' })
    assert.equal((await runs(page))['orkest.new'], newCount + 1)
    assert.equal((await runs(page))['orkest.search'], 2)

    // A modal with focus inside the owning surface must block native priority as well as DOM.
    await page.evaluate(() => {
      const dialog = document.createElement('div'); dialog.id = 'shortcut-test-modal'; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true')
      const input = document.createElement('input'); dialog.append(input); document.querySelector('[data-orkest-workbench]')!.append(dialog); input.focus()
    })
    const ownedRuns = await runs(page)
    await pressCommand(page, profile, 'orkest.new'); await pressCommand(page, profile, 'orkest.search')
    assert.deepEqual(await runs(page), ownedRuns)
    await page.evaluate(() => { document.getElementById('shortcut-test-modal')!.remove() })
    await page.locator('[data-rail-item="task"]').focus()
    await pressCommand(page, profile, 'orkest.new'); await pressCommand(page, profile, 'orkest.search')
    assert.deepEqual(await runs(page), ownedRuns, 'outside focus does not run Orkest')

    // Original bindings retain their original commands, both inside and outside Orkest.
    // Linux Web intentionally has no dsh session.new/search defaults; absence must remain intact.
    for (const focus of ['[data-new-entry-goal]', '[data-rail-item="task"]']) {
      for (const id of ['session.search', 'session.new']) {
        if (baseline.rows.find(row => row.id === id)?.binding == null) continue
        await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).selectPanel('orkest-workbench') })
        await page.locator('[data-threads-surface]').waitFor({ timeout: 5000 })
        await page.locator('[data-threads-new]').click()
        await page.locator(focus).focus()
        const before = (await runs(page))[id] ?? 0
        await pressCommand(page, profile, id)
        await page.waitForFunction(({ id, before }) => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).runs[id] === before + 1, { id, before })
        if (id === 'session.new') await page.locator('[data-orkest-workbench]').waitFor({ state: 'detached', timeout: 5000 })
        else await page.keyboard.press('Escape')
      }
    }
    assert.equal((await runs(page))['orkest.new'], ownedRuns['orkest.new'])
    assert.equal((await runs(page))['orkest.search'], ownedRuns['orkest.search'])
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).selectPanel(null) })
    await page.locator('[data-orkest-workbench]').waitFor({ state: 'detached' })
    await pressCandidate(page, profile, 'Comma'); await pressCandidate(page, profile, 'Period')
    const after = await page.evaluate(() => { const probe = Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe; return { rows: probe.service.catalog.getSnapshot(), fixed: probe.service.fixedCatalog.getSnapshot(), document: JSON.stringify(probe.service.config.getSnapshot().document), writes: probe.writes, subscriptions: probe.subscriptions } })
    assert.equal(after.rows.some(row => row.id.startsWith('orkest.')), false, 'unload disposes commands')
    assert.deepEqual(after.rows, baseline.rows.filter(row => !row.id.startsWith('orkest.')), 'original full editable catalog preserved')
    assert.deepEqual(after.fixed, baseline.fixed, 'fixed reservations preserved')
    assert.equal(after.document, baseline.document); assert.equal(after.writes, 0); assert.equal(after.subscriptions, 0)
    assert.equal((await runs(page))['orkest.new'], ownedRuns['orkest.new'])
    assert.equal((await runs(page))['orkest.search'], ownedRuns['orkest.search'])
    console.log(JSON.stringify({ profile, commands: baseline.rows.length, fixed: baseline.fixed.map(row => row.id), delivery: profile === 'desktop:windows' || profile === 'desktop:macos' ? 'test preload -> shipped native adapter -> Registry' : 'Playwright keyboard -> DOM -> shipped Registry' }))
  } finally { await page.close() }
})

for (const profile of ['desktop:windows', 'desktop:macos'] as const) test(`T031 ${profile}: user binding changes/clear/conflicts update hints and actual native response, without writes`, { skip: SKIP }, async () => {
  const page = await openPlatform(env.current, profile)
  try {
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service?.config.getSnapshot().status === 'ready')
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).publish({ 'orkest.new': null, 'orkest.search': null }) })
    await page.waitForFunction(() => document.querySelector('[data-task-new]')?.textContent?.includes('未绑定') === true)
    assert.equal(await page.locator('[data-task-new]').getAttribute('aria-keyshortcuts'), null)
    await page.locator('[data-task-new]').focus(); await pressCandidate(page, profile, 'Comma'); await pressCandidate(page, profile, 'Period')
    assert.deepEqual(await runs(page), {})
    await page.locator('[data-task-new]').click(); await page.locator('[data-new-entry-card]').waitFor()
    await page.locator('[data-rail-search]').click(); await page.locator('[data-command-search]').waitFor(); await page.keyboard.press('Escape')
    await page.locator('[data-command-search]').waitFor({ state: 'detached' })
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).publish({ 'orkest.new': { code: 'Comma', modifiers: ['primary', 'shift'] }, 'orkest.search': { code: 'Comma', modifiers: ['primary', 'shift'] } }) })
    await page.waitForFunction(() => document.querySelector('[data-task-new]')?.textContent?.includes('快捷键冲突') === true)
    await page.locator('[data-task-new]').focus(); await pressCandidate(page, profile, 'Comma')
    assert.deepEqual(await runs(page), {})
    assert.equal(await page.locator('[data-rail-search]').getAttribute('aria-keyshortcuts'), null)
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).publish({ 'orkest.new': { code: 'Slash', modifiers: ['primary', 'shift', 'alt'] } }) })
    await page.waitForFunction(() => document.querySelector('[data-task-new]')?.getAttribute('aria-keyshortcuts')?.includes('/') === true)
    await page.locator('[data-task-new]').focus()
    await pressCandidate(page, profile, 'Comma'); assert.deepEqual(await runs(page), {}, 'old default stops responding')
    await pressCommand(page, profile, 'orkest.new'); assert.equal((await runs(page))['orkest.new'], 1)
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).emit('Slash', false, true, ['control', 'shift', 'alt']) })
    assert.equal((await runs(page))['orkest.new'], 1, 'stale revision ignored')
    assert.equal(await page.evaluate(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).writes), 0)
  } finally { await page.close() }
})

test('T106 Web DOM: locally consumed input and composition cannot run Orkest commands', { skip: SKIP }, async () => {
  const profile = 'web:windows' as const
  const page = await openPlatform(env.current, profile)
  try {
    await page.locator('[data-task-new]').click()
    await page.locator('[data-new-entry-goal]').focus()
    await page.locator('[data-new-entry-goal]').evaluate(element => {
      const stop = (event: Event): void => { event.preventDefault() }
      element.addEventListener('keydown', stop)
      Reflect.set(globalThis, '__stopShortcut', () => { element.removeEventListener('keydown', stop) })
    })
    await pressCandidate(page, profile, 'Comma'); await pressCandidate(page, profile, 'Period')
    assert.deepEqual(await runs(page), {}, 'local consumption remains owned by the input')
    await page.evaluate(() => { (Reflect.get(globalThis, '__stopShortcut') as () => void)() })
    await page.locator('[data-new-entry-goal]').dispatchEvent('compositionstart')
    await pressCandidate(page, profile, 'Comma'); await pressCandidate(page, profile, 'Period')
    assert.deepEqual(await runs(page), {}, 'IME composition guard from the real DOM adapter')
    await page.locator('[data-new-entry-goal]').dispatchEvent('compositionend')
    await page.keyboard.press('a') // clear the adapter's trailing composition checkpoint
    await pressCandidate(page, profile, 'Period')
    await page.locator('[data-command-search]').waitFor({ timeout: 5000 })
    assert.equal((await runs(page))['orkest.search'], 1, 'positive control after local/IME guards')
  } finally { await page.close() }
})

for (const profile of ['web:windows', 'desktop:windows', 'desktop:macos'] as const) test(`T029 ${profile}: pre-existing original command override and dormant preferences survive Orkest`, { skip: SKIP }, async () => {
  const page = await openPlatform(env.current, profile, true)
  try {
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service?.config.getSnapshot().status === 'ready')
    const read = () => page.evaluate(() => {
      const probe = Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe
      return { document: probe.service.config.getSnapshot().document, row: probe.service.catalog.getSnapshot().find(row => row.id === 'session.new'), writes: probe.writes, raw: localStorage.getItem('dsh.keybindings.v1') }
    })
    const before = await read()
    const preferences = (before.document as { profiles: Record<string, Record<string, unknown>> }).profiles[profile]
    assert.ok(preferences)
    assert.equal(preferences['dormant.command'], null)
    assert.deepEqual(before.row?.binding, { code: 'KeyN', modifiers: profile.endsWith('macos') ? ['alt', 'shift', 'meta'] : ['control', 'alt', 'shift'] })
    await page.locator('[data-task-new]').focus(); await pressCommand(page, profile, 'orkest.new')
    await page.locator('[data-new-entry-card]').waitFor()
    await page.locator('[data-new-entry-goal]').focus(); await pressCommand(page, profile, 'session.new')
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).runs['session.new'] === 1)
    assert.equal((await runs(page))['orkest.new'], 1)
    assert.deepEqual(await read(), before, 'accepted document, stored raw bytes, original row and zero preference writes remain identical')
  } finally { await page.close() }
})

for (const profile of ['desktop:windows', 'desktop:macos'] as const) test(`T031 ${profile}: an existing dsh user binding wins a collision with Orkest defaults`, { skip: SKIP }, async () => {
  const page = await openPlatform(env.current, profile)
  try {
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service?.config.getSnapshot().status === 'ready')
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).publish({ 'session.new': { code: 'Comma', modifiers: ['primary', 'shift'] } }) })
    await page.waitForFunction(() => document.querySelector('[data-task-new]')?.textContent?.includes('快捷键冲突') === true)
    assert.equal(await page.locator('[data-task-new]').getAttribute('aria-keyshortcuts'), null)
    // BUG-20261112001：未选任务时主区默认就是任务新建页（BUG-20261031002），卡片断言分不出 orkest.new 是否误触发、还要和
    // dsh 卸载工作台赛跑。先选中一个任务（此时新建卡片不该出现），按键前装观察器记录卡片是否出现过，卸载后再判。
    await newTask(page, `T031 ${profile} 冲突前置任务`)
    assert.equal(await page.locator('[data-new-entry-card]').count(), 0, 'precondition: a selected task shows no new-entry card')
    await page.evaluate(() => {
      const seen = { card: 0 }
      Reflect.set(globalThis, '__t031Seen', seen)
      new MutationObserver(() => { if (document.querySelector('[data-new-entry-card]') !== null) seen.card += 1 }).observe(document.body, { childList: true, subtree: true })
    })
    const before = await page.evaluate(() => JSON.stringify((Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service.config.getSnapshot().document))
    await page.locator('[data-task-new]').focus(); await pressCandidate(page, profile, 'Comma')
    await page.waitForFunction(() => (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).runs['session.new'] === 1)
    assert.deepEqual(await runs(page), { 'session.new': 1 }, 'modified dsh binding runs its original command; Orkest is disabled by the conflict')
    await page.locator('[data-orkest-workbench]').waitFor({ state: 'detached', timeout: 5000 })
    assert.equal(await page.evaluate(() => (Reflect.get(globalThis, '__t031Seen') as { card: number }).card), 0, 'no new-entry card appeared at any point before the workbench unmounted')
    await page.evaluate(() => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).selectPanel('orkest-workbench') })
    await page.locator('[data-task-new]').click(); await page.locator('[data-new-entry-card]').waitFor()
    const after = await page.evaluate(() => { const probe = Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe; return { document: JSON.stringify(probe.service.config.getSnapshot().document), writes: probe.writes } })
    assert.equal(after.document, before); assert.equal(after.writes, 0)
  } finally { await page.close() }
})
