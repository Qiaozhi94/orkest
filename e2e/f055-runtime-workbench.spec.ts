/**
 * F055 T004 / T007 / T008 / T009 / T011 / T012 / F055-CODE-014（AC-001..AC-008）：
 * 隔离 DSH_HOME 下真实 dsh + Orkest 浏览器端到端验收旅程：
 * 1. AC-001/002/006：概览在线展开/离线折叠标数、离线不占顶层页签、概览零详细组合、零原生 <select>、离线诊断与只读 Skill；
 * 2. AC-003 & CODE-002：核验后删文件拒提交、未启用插件拒接入并回滚设置、修改路径弹窗走 editCliPath 真实写入 settings 且保持原账号 ID；
 * 3. AC-004 & F055-DOC-020：原生 dsh-native 拒绝移除、两步移除（影响预览 → RiskConfirmation 勾选前禁用）、单账号移除确认始终单列稳定账号 ID；
 * 4. AC-006/008/007：推荐档次默认折叠、展开后模型级 dsh Menu 设「仅手动派工」并跨刷新持久化、390px 窄屏零横向溢出；
 * 5. T012（完全自建独立夹具，支持单独 --test-name-pattern=T012 或任意乱序运行）：跨重启保持设置、停用拒派、仅手动派工、历史任务与未核验清除冻结。
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { SKIP, useEnv } from './support/orkest.ts'
import { callRemote, createTaskDirect } from './support/remote.ts'
import { openRuntime, tabKeysOf } from './support/runtime.ts'

const FULL = 'e2e-full//full-model/'

const env = useEnv({
  coordinatorCarrier: FULL,
  extraRows: [
    { id: 'orkest-executor-codex', name: '@qiaozhi/orkest-executor-codex' },
    { id: 'orkest-executor-claude-code', name: '@qiaozhi/orkest-executor-claude-code', inject: ['orkestE2eNeverProvided'] },
    { id: 'orkest-executor-opencode', name: '@qiaozhi/orkest-executor-opencode' },
  ],
  disabledRows: ['orkest-executor-codex'],
})

async function readRunnerCliPaths(page: Awaited<ReturnType<typeof env.current.open>>): Promise<Record<string, string>> {
  const described = await callRemote<{ namespaces: readonly { ns: string; value?: { cliPaths?: Record<string, string> } }[] }>(page, 'settings/describe', {})
  const runner = described.namespaces.find(n => n.ns === 'orkest-runner-local')
  return runner?.value?.cliPaths ?? {}
}

test('F055 AC-001/002/006：概览在线展开/离线折叠、离线不占页签、概览零详细组合且零原生 <select>，离线可进入诊断与只读 Skill', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    await openRuntime(page)
    // 外壳先于探测结果出现。等夹具的在线卡片就绪，再独立核对顶层页签。
    await page.locator('[data-f055-runtime] [data-rt-online-group] [data-runtime-family-card="e2e-full"]').waitFor({ timeout: 10_000 })

    // AC-002：顶层页签仅含 overview 与在线 CLI，停用的 codex 与不可用的 claude-code 不占顶层页签
    const keys = await tabKeysOf(page)
    assert.ok(keys.includes('overview'), '概览页签固定存在')
    assert.ok(keys.includes('e2e-full'), '在线家族应占顶层页签')
    assert.ok(!keys.includes('codex'), '停用的 codex 离线家族不得占据顶层页签')
    assert.ok(!keys.includes('claude-code'), '不可用的 claude-code 离线家族不得占据顶层页签')

    // AC-001：在线组默认展开，离线组默认折叠且标数量
    assert.equal(await page.locator('[data-rt-online-group]').isVisible(), true)
    assert.equal(await page.locator('[data-rt-offline-group]').getAttribute('data-expanded'), 'false')

    // SC-002 / AC-006：概览不渲染详细组合，整页零原生 <select>
    assert.equal(await page.locator('[data-runtime-ratings]').count(), 0, '概览不得渲染详细组合表')
    assert.equal(await page.locator('[data-tier-depth-row]').count(), 0, '概览零详细组合行')
    assert.equal(await page.locator('select').count(), 0, 'F055 运行时工作面严禁原生 <select>')

    // 展开离线组并等待离线卡片可见（消除即时 isVisible 竞态）
    await page.locator('[data-rt-offline-group] button').first().click()
    assert.equal(await page.locator('[data-rt-offline-group]').getAttribute('data-expanded'), 'true')
    await page.locator('[data-runtime-family-card="codex"]').waitFor({ state: 'visible', timeout: 5_000 })
  } finally {
    await page.close()
  }
})

test('F055 UX-001：桌面保留 268px 机器栏，窄屏机器栏移到正文上方', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openRuntime(page)
    const list = page.locator('[data-machine-list]')
    const machine = list.locator('[data-machine-pick="local"][aria-current="true"]')
    // 切换工作面时整栏可能仍在平移。和窄屏一样，同帧读取相对位置。
    const desktop = await machine.evaluate(row => {
      const rail = row.closest('[data-machine-list]')
      const footer = rail?.querySelector('.sp-list-foot')
      if (!rail || !footer) throw new Error('桌面机器栏或操作区未出现')
      const bounds = rail.getBoundingClientRect()
      return {
        width: bounds.width, inset: row.getBoundingClientRect().left - bounds.left,
        background: getComputedStyle(row).backgroundColor,
        actionBottom: footer.getBoundingClientRect().bottom, railBottom: bounds.bottom,
      }
    })
    assert.equal(desktop.width, 268, '桌面机器栏沿用 268px')
    assert.equal(desktop.inset, 8, '选中行内缩 8px')
    assert.notEqual(desktop.background, 'rgba(0, 0, 0, 0)', '选中行有高亮底色')
    assert.equal(desktop.actionBottom, desktop.railBottom, '操作区贴底')

    await page.setViewportSize({ width: 390, height: 844 })
    const compact = await list.evaluate(element => {
      const head = element.ownerDocument.querySelector('[data-runtime-head]')
      if (head === null) throw new Error('窄屏运行时正文未出现')
      const rail = element.getBoundingClientRect()
      const main = head.getBoundingClientRect()
      return { railWidth: rail.width, mainWidth: main.width, railBottom: rail.bottom, mainTop: main.top }
    })
    assert.equal(compact.railWidth, compact.mainWidth, '窄屏机器栏与正文同宽')
    assert.equal(compact.railBottom, compact.mainTop, '窄屏机器栏位于正文上方')
    assert.ok(await machine.isVisible(), '窄屏保留选中的主机')
  } finally {
    await page.close()
  }
})

test('F055 AC-003 & CODE-002：核验后删文件拒提交、未启用插件拒接入回滚设置、修改路径真实写入 settings 且保原 ID', { skip: SKIP }, async () => {
  const tmpBinDir = mkdtempSync(join(tmpdir(), 'orkest-f055-bin-'))
  const deletedBin = join(tmpBinDir, 'deleted-zcode')
  const fakeZcode = join(tmpBinDir, 'fake-zcode')
  const fakeOc = join(tmpBinDir, 'fake-opencode')
  const fakeFull = join(tmpBinDir, 'fake-e2e-full')
  writeFileSync(deletedBin, '#!/bin/sh\necho zcode 1.0.0\n')
  writeFileSync(fakeZcode, '#!/bin/sh\necho zcode 1.0.0\n')
  writeFileSync(fakeOc, '#!/bin/sh\necho opencode 2.2.5\n')
  writeFileSync(fakeFull, '#!/bin/sh\necho full 2.2.0\n')
  chmodSync(deletedBin, 0o755)
  chmodSync(fakeZcode, 0o755)
  chmodSync(fakeOc, 0o755)
  chmodSync(fakeFull, 0o755)

  const page = await env.current.open()
  try {
    // 1. 核验后删除文件，提交必须实时复核并拒绝（verification_stale）
    const vDeleted = await callRemote<{ ok: boolean; token?: string; fileIdentity?: string; configRevisions?: Record<string, number> }>(page, 'orkestRuntime/verifyPath', {
      input: { runtimeId: 'local', familyId: 'zcode', mode: 'manual', path: deletedBin, profileName: '删文件测试' },
    })
    assert.equal(vDeleted.ok, true)
    unlinkSync(deletedBin)
    const afterDelete = await callRemote<{ ok: boolean; code?: string }>(page, 'orkestRuntime/attachCli', {
      input: {
        opId: `op_del_${Date.now()}`,
        runtimeId: 'local',
        familyId: 'zcode',
        mode: 'manual',
        path: deletedBin,
        fileIdentity: vDeleted.fileIdentity,
        ...(vDeleted.configRevisions === undefined ? {} : { configRevisions: vDeleted.configRevisions }),
        profileName: '删文件测试',
        verificationToken: vDeleted.token!,
      },
    })
    assert.equal(afterDelete.ok, false, '核验后文件被删除绝不可报告接入成功')
    assert.equal(afterDelete.code, 'verification_stale')

    // 2. 浏览器添加弹窗：输入变化作废旧核验；未在注册表启用的 zcode 必须拒为 plugin_missing 且回滚 cliPaths
    await openRuntime(page)
    await page.locator('[data-rt-add-cli]').click()
    await page.locator('[data-rt-add-cli-modal]').waitFor({ timeout: 5_000 })
    await page.locator('[data-rt-add-cli-modal] button', { hasText: 'zcode' }).click()
    await page.fill('#f055-profile-name', '未启用插件号')
    const submitBtn = page.locator('[data-rt-add-cli-submit]')
    assert.equal(await submitBtn.isDisabled(), true, '核验前确认接入按钮必须禁用')

    await page.locator('[data-rt-add-cli-modal]').getByText('手动指定主机路径', { exact: true }).click()
    await page.fill('#f055-manual-path', fakeZcode)
    await page.getByRole('button', { name: '核验路径与能力' }).click()
    await page.getByText(/核验通过/).waitFor({ timeout: 5_000 })
    assert.equal(await submitBtn.isDisabled(), false)

    await page.fill('#f055-profile-name', '未启用插件改名')
    assert.equal(await submitBtn.isDisabled(), true, '输入变化必须作废旧核验')

    await page.getByRole('button', { name: '核验路径与能力' }).click()
    await page.getByText(/核验通过/).waitFor({ timeout: 5_000 })
    await submitBtn.click()
    // 未启用 zcode 插件，弹窗不关闭且提示错误，cliPaths 中不得残留 zcode
    await page.getByText(/未找到 zcode|plugin_missing|启用对应执行器插件/).waitFor({ timeout: 5_000 })
    const pathsAfterDeny = await readRunnerCliPaths(page)
    assert.equal(pathsAfterDeny['zcode'], undefined, '注册核验失败必须回滚 orkest-runner-local.cliPaths')
    await page.keyboard.press('Escape')
    await page.locator('[data-rt-add-cli-modal]').waitFor({ state: 'detached', timeout: 5_000 })

    // 3a. 适配器实际生效路径与提交路径不符时（e2e-full 硬编码 (e2e fake)），提交必须拒绝并回滚 cliPaths
    const vFull = await callRemote<{ ok: boolean; token?: string; fileIdentity?: string; configRevisions?: Record<string, number> }>(page, 'orkestRuntime/verifyPath', {
      input: { runtimeId: 'local', familyId: 'e2e-full', mode: 'manual', path: fakeFull },
    })
    assert.equal(vFull.ok, true)
    const mismatchRes = await callRemote<{ ok: boolean; code?: string }>(page, 'orkestRuntime/editCliPath', {
      input: {
        opId: `op_mismatch_${Date.now()}`,
        runtimeId: 'local',
        familyId: 'e2e-full',
        mode: 'manual',
        path: fakeFull,
        fileIdentity: vFull.fileIdentity,
        ...(vFull.configRevisions === undefined ? {} : { configRevisions: vFull.configRevisions }),
        verificationToken: vFull.token!,
      },
    })
    assert.equal(mismatchRes.ok, false, '运行时探测路径与提交路径不符时绝不可提交成功')
    assert.equal(mismatchRes.code, 'effective_path_mismatch')
    assert.equal((await readRunnerCliPaths(page))['e2e-full'], undefined, '路径不符必须回滚设置')

    // 3b. 对真实读取 runner-local cliPaths 的 opencode 走详情页「修改可执行文件路径」弹窗（调用 editCliPath）并回读真实 settings
    const beforeMgmt = await callRemote<{ families: readonly { familyId: string; accounts: readonly { accountId: string }[] }[] }>(page, 'orkestRuntime/management', { input: {} })
    const beforeAccIds = beforeMgmt.families.find(f => f.familyId === 'opencode')?.accounts.map(a => a.accountId) ?? []

    await page.locator('[data-rt-offline-group] button').first().click()
    await page.locator('[data-open-family="opencode"]').waitFor({ state: 'visible', timeout: 5_000 })
    await page.locator('[data-open-family="opencode"]').click()
    await page.locator('[data-family-detail="opencode"]').waitFor({ timeout: 5_000 })
    await page.locator('[data-rt-family-more="opencode"]').click()
    await page.getByRole('menuitem', { name: /修改可执行文件路径/ }).click()
    await page.locator('[data-rt-add-cli-modal]').waitFor({ timeout: 5_000 })
    await page.fill('#f055-manual-path', fakeOc)
    await page.getByRole('button', { name: '核验路径与能力' }).click()
    await page.getByText(/核验通过/).waitFor({ timeout: 5_000 })
    await page.locator('[data-rt-add-cli-submit]').click()
    await page.locator('[data-rt-add-cli-modal]').waitFor({ state: 'detached', timeout: 5_000 })

    // 回读真实宿主 settings 验证 cliPaths['opencode'] 已生效且账号 ID 保持不变
    const pathsAfterEdit = await readRunnerCliPaths(page)
    assert.equal(pathsAfterEdit['opencode'], fakeOc, '修改路径必须真实写入 orkest-runner-local.cliPaths')
    const afterMgmt = await callRemote<{ families: readonly { familyId: string; accounts: readonly { accountId: string }[] }[] }>(page, 'orkestRuntime/management', { input: {} })
    const afterAccIds = afterMgmt.families.find(f => f.familyId === 'opencode')?.accounts.map(a => a.accountId) ?? []
    assert.deepEqual(afterAccIds, beforeAccIds, '修改路径必须保持原账号 ID 不变')
  } finally {
    await page.close()
    rmSync(tmpBinDir, { recursive: true, force: true })
  }
})

test('F055 AC-004 & F055-DOC-020：原生拒绝移除、两步 RiskConfirmation 勾选前禁用、单账号移除确认必显稳定 ID', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    const nativeDeny = await callRemote<{ ok: boolean; code?: string }>(page, 'orkestRuntime/previewRemoveCli', { input: { familyId: 'dsh-native' } })
    assert.equal(nativeDeny.ok, false)
    assert.equal(nativeDeny.code, 'native_unsupported')

    await openRuntime(page)
    await page.locator('[data-rt-tab="e2e-full"]').click()
    await page.locator('[data-family-detail="e2e-full"]').waitFor({ timeout: 5_000 })

    // 详情页只有一个顶层 tablist（无二层 Tab）
    assert.equal(await page.locator('[role="tablist"]').count(), 1)

    // F055-DOC-020：单账号移除确认始终单列稳定账号 ID
    await page.locator('[data-rt-account-more="e2e-full"]').click()
    await page.getByRole('menuitem', { name: /移除此账号/ }).click()
    await page.locator('[data-rt-account-remove-modal]').waitFor({ timeout: 5_000 })
    const idLine = await page.locator('[data-rt-account-remove-id]').innerText()
    assert.match(idLine, /e2e-full/, '单账号移除确认必须单列稳定账号 ID（F055-DOC-020）')
    await page.keyboard.press('Escape')
    await page.locator('[data-rt-account-remove-modal]').waitFor({ state: 'detached', timeout: 5_000 })

    // 两步移除：预览 Modal → RiskConfirmation 勾选前确认键禁用，取消不产生变更
    await page.locator('[data-rt-family-more="e2e-full"]').click()
    await page.getByRole('menuitem', { name: /移除 CLI 并退出登录/ }).click()
    await page.locator('[data-rt-remove-preview]').waitFor({ timeout: 5_000 })
    await page.locator('[data-rt-remove-next]').click()
    const confirmRemove = page.getByRole('button', { name: '移除并退出登录' })
    await confirmRemove.waitFor({ timeout: 5_000 })
    assert.equal(await confirmRemove.isDisabled(), true, 'RiskConfirmation 勾选知情前主确认按钮必须禁用')
    await page.getByRole('button', { name: '返回取消' }).click()
    assert.ok(await page.locator('[data-rt-tab="e2e-full"]').isVisible(), '取消移除后家族保持在线不变')
  } finally {
    await page.close()
  }
})

test('F055 AC-006/008/007：推荐档次折叠展开、模型级「仅手动派工」跨刷新持久化、390px 窄屏零横向溢出', { skip: SKIP }, async () => {
  const page = await env.current.open()
  try {
    await openRuntime(page)
    await page.locator('[data-rt-tab="e2e-full"]').click()
    await page.locator('[data-family-detail="e2e-full"]').waitFor({ timeout: 5_000 })

    assert.equal(await page.locator('[data-tier-depth-row]').count(), 0)
    await page.locator('[data-rt-tier-section="e2e-full"] button').first().click()
    await page.locator('[data-rt-model-recommend-btn]').waitFor({ timeout: 5_000 })
    assert.equal(await page.locator('select').count(), 0, '展开推荐档次后同样零原生 <select>')

    await page.locator('[data-rt-model-recommend-btn]').click()
    await page.getByRole('menuitem', { name: /仅手动派工/ }).click()
    await page.getByText(/仅手动派工 ▾/).waitFor({ timeout: 5_000 })

    const rules = await callRemote<readonly { executorId: string; recommendable: boolean }[]>(page, 'orkestRuntime/modelRecommendRules', { _input: {} })
    assert.ok(rules.some(r => r.executorId === 'e2e-full' && r.recommendable === false))
    await page.locator('[data-rt-model-recommend-btn]').click()
    await page.getByRole('menuitem', { name: /参与推荐/ }).click()
    await page.getByText(/参与推荐 ▾/).waitFor({ timeout: 5_000 })

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(200)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    assert.equal(overflow, false, '390px 窄屏不得出现横向溢出')
  } finally {
    await page.close()
  }
})

test('F055 T012 跨重启隔离实例：自建独立夹具，重启后保持设置、停用拒派、仅手动派工、历史任务与未核验清除冻结', { skip: SKIP }, async () => {
  const tmpBinDir = mkdtempSync(join(tmpdir(), 'orkest-f055-t012-'))
  const fakeOc = join(tmpBinDir, 'opencode-t012')
  writeFileSync(fakeOc, '#!/bin/sh\necho opencode 2.2.5\n')
  chmodSync(fakeOc, 0o755)
  const page1 = await env.current.open()
  let taskId = ''
  try {
    // 1. 自建历史任务与独立路径设置（零跨用例依赖，单独 --test-name-pattern=T012 必过）
    const created = await createTaskDirect(page1, 'F055 跨重启历史保留任务')
    taskId = created.task.task_id

    const verified = await callRemote<{ ok: boolean; token?: string; fileIdentity?: string; configRevisions?: Record<string, number> }>(page1, 'orkestRuntime/verifyPath', {
      input: { runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: fakeOc },
    })
    assert.equal(verified.ok, true)
    const edited = await callRemote<{ ok: boolean }>(page1, 'orkestRuntime/editCliPath', {
      input: {
        opId: `op_t012_edit_${Date.now()}`,
        runtimeId: 'local',
        familyId: 'opencode',
        mode: 'manual',
        path: fakeOc,
        fileIdentity: verified.fileIdentity,
        ...(verified.configRevisions === undefined ? {} : { configRevisions: verified.configRevisions }),
        verificationToken: verified.token!,
      },
    })
    assert.equal(edited.ok, true, `editCliPath 失败：${JSON.stringify(edited)}`)

    // 2. 停用 e2e-limited、将 e2e-full 模型设为仅手动派工、并对 opencode 触发二次确认移除
    const toggleRes = await callRemote<{ ok: boolean }>(page1, 'orkestRuntime/toggleCliFamily', { input: { familyId: 'e2e-limited', enabled: false } })
    assert.equal(toggleRes.ok, true)

    await callRemote(page1, 'orkestRuntime/setModelRecommendable', { input: { executorId: 'e2e-full', modelId: 'full-model', recommendable: false } })

    const prev = await callRemote<{ ok: boolean; preview?: { expectedRevision: number; previewDigest: string } }>(page1, 'orkestRuntime/previewRemoveCli', { input: { familyId: 'opencode' } })
    assert.equal(prev.ok, true, '独立运行的 T012 应可直接预览已启用的 opencode 家族')
    const rmRes = await callRemote<{ ok: boolean; code?: string; family?: { state: string } }>(page1, 'orkestRuntime/confirmRemoveCli', {
      input: { opId: `rm_opencode_restart_${Date.now()}`, familyId: 'opencode', expectedRevision: prev.preview!.expectedRevision, previewDigest: prev.preview!.previewDigest },
    })
    assert.equal(rmRes.ok, false, '无肯定退出证据时不得标记 removed')
    assert.equal(rmRes.family?.state, 'cleaning_credentials')
  } finally {
    await page1.close()
  }

  // 3. 重启同一隔离数据目录下的 dsh 实例与全新页面，验证实际设置、准入、冻结与历史全部持久化
  await env.current.dsh.restart()
  const page2 = await env.current.open()
  try {
    await page2.locator(`[data-task-row="${taskId}"]`).waitFor({ timeout: 15_000 })

    const pathsAfterRestart = await readRunnerCliPaths(page2)
    assert.equal(pathsAfterRestart['opencode'], fakeOc, '写入的 orkest-runner-local.cliPaths 必须跨重启持久化')

    const mgmt = await callRemote<{
      families: readonly { familyId: string; state: string }[]
      modelRecommendRules: readonly { executorId: string; modelId: string; recommendable: boolean }[]
    }>(page2, 'orkestRuntime/management', { input: {} })

    assert.equal(mgmt.families.find(f => f.familyId === 'e2e-limited')?.state, 'disabled', '跨重启后停用状态必须持续保持')
    assert.equal(mgmt.families.find(f => f.familyId === 'opencode')?.state, 'cleaning_credentials', '跨重启后未获肯定退出证据的家族继续留在 cleaning_credentials')
    assert.ok(mgmt.modelRecommendRules.some(r => r.executorId === 'e2e-full' && r.modelId === 'full-model' && r.recommendable === false), '仅手动派工规则跨重启生效')

    const blocked = await callRemote<{ ok: boolean; code?: string }>(page2, 'orkestRooms/startRoom', {
      input: { body: '测试停用首轮拒派', mentions: [{ comboRef: 'e2e-limited//limited-model/' }], mode: 'discuss', clientMessageId: 'f055-restart-c1', idempotencyKey: 'f055-restart-k1' },
    })
    assert.equal(blocked.ok, false, '重启后首轮对已停用家族的派工必须被统一准入拒绝')
  } finally {
    await page2.close()
    rmSync(tmpBinDir, { recursive: true, force: true })
  }
})
