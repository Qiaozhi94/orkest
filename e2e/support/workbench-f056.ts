/**
 * F056 Phase 1（`T009`、`T011`–`T015`）共享的契约锚点与双项目夹具助手。
 *
 * 所有 `data-*` 选择器与 `spec.md` / `design.md` 一一对应，供 Phase 1 失败基线与 Phase 2–4 实装共用，
 * 避免各 spec 各自发明一套锚点名。夹具均经公开 Remote 与替身执行器建立，不触碰生产内部实现。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Page } from 'playwright'
import type { ArtifactListView, ArtifactsNotReady } from '../../packages/artifact/src/types.ts'

import { createClaim, FULL, LIMITED, sendVia, waitTerminal } from './evidence.ts'
import { createProjectDirect } from './project-f042.ts'
import type { ProjectRow } from './project-f042.ts'
import { archiveTaskDirect, callRemote, createTaskDirect, firstComboRef, startSoloRoom } from './remote.ts'

/** F056 跨页稳定 DOM 契约锚点（Phase 2–4 实装须严格对齐）。 */
export const F056_SELECTORS = {
  railItem: (key: string) => `[data-rail-item="${key}"]`,
  railGroup: (group: 'primary' | 'planned' | 'system' | 'tools') => `[data-rail-group="${group}"]`,
  projectScope: '[data-project-scope]',
  projectScopeOption: (scope: string) => `[data-project-scope-option="${scope}"]`,
  detailBack: '[data-detail-back]',
  tempVisitBanner: '[data-temp-visit-banner]',
  outOfScopePending: '[data-out-of-scope-pending]',
  outOfScopeCount: '[data-out-of-scope-count]',
  outOfScopeItem: (requestId: string) => `[data-out-of-scope-item="${requestId}"]`,
  legacyDraftPrompt: '[data-legacy-draft-prompt]',
  legacyDraftConfirm: '[data-legacy-draft-confirm]',
  scopeInvalidNotice: '[data-scope-invalid-notice]',
  layoutMode: (mode: 'standard' | 'inspect' | 'focus') => `[data-layout-mode="${mode}"]`,
  layoutCurrent: '[data-layout-current]',
  layoutFocusExit: '[data-layout-focus-exit]',
  layoutPinToggle: '[data-layout-pin]',
  approvalBar: '[data-approval-bar]',
  approvalBarOpen: '[data-approval-bar-open]',
  approvalUnifiedList: '[data-approval-unified-list]',
  approvalUnifiedItem: (requestId: string) => `[data-approval-unified-item="${requestId}"]`,
  memberReplyHeader: '[data-member-reply-header]',
  memberReplyStatus: '[data-member-reply-status]',
  memberReplyElapsed: '[data-member-reply-elapsed]',
  memberReplyTime: '[data-member-reply-time]',
  steerFollowup: '[data-steer-followup]',
  composerFixed: '[data-composer-fixed]',
  composerPreview: '[data-composer-preview]',
  composerPreviewTarget: '[data-composer-preview-target]',
  composerPreviewInstance: '[data-composer-preview-instance]',
  composerInvalidSourceBanner: '[data-composer-invalid-source]',
  composerRemoveInvalidSource: '[data-composer-remove-invalid-source]',
  taskTab: (tab: 'overview' | 'room' | 'acceptance' | 'resources') => `[data-tab="${tab}"]`,
  overviewFindingCard: '[data-overview-finding-summary]',
  overviewFindingCount: '[data-overview-finding-count]',
  projectOverviewTab: '[data-project-tab="overview"]',
  projectOverviewAcceptList: '[data-project-overview-accept-list]',
  projectOverviewAcceptRow: (taskId: string) => `[data-project-accept-row="${taskId}"]`,
  artifactVersionItem: (rev: string) => `[data-artifact-version="${rev}"]`,
  artifactQuoteBlocked: '[data-artifact-quote-blocked]',
  notifyInboxPopover: '[data-ntf-inbox]',
  notifyBell: '[data-ntf-bell]',
  notifyOpenRequest: (requestId: string) => `[data-notify-request="${requestId}"]`,
  notifyLegacyDispatchBanner: '[data-notify-legacy-dispatch-limit]',
  themeSelect: '[data-theme-select]',
} as const

export interface DualProjectFixture {
  readonly rootDir: string
  readonly projectA: ProjectRow
  readonly projectB: ProjectRow
  readonly taskA: { readonly taskId: string; readonly roomId: string; readonly goal: string }
  readonly taskB: { readonly taskId: string; readonly roomId: string; readonly goal: string }
  readonly unownedTask: { readonly taskId: string; readonly roomId: string; readonly goal: string }
  readonly archivedTaskA: { readonly taskId: string; readonly roomId: string; readonly goal: string }
  readonly soloRoomA: string
  cleanup(): void
}

// 与 v2.0 room.js 的 codeFor 及 artifacts.js 的 assetRecord 一致。
const paymentV2 = `export async function pay(order) {
  const payment = await findByOrder(order.id)
  if (payment) return payment

  return gateway.charge(order)
}`

interface DeliveryTurn {
  readonly markers: string
  readonly answer: string
  readonly files?: Record<string, string>
}

function sampleDelivery(revision: 1 | 2) {
  return {
    'payments.ts': revision === 1 ? 'export async function pay(order) {\n  return gateway.charge(order)\n}' : paymentV2,
    'test-report.md': `# 支付模块 · 单元测试\n通过 ${revision === 1 ? '14' : '18'} 项 · 失败 0 项\n集成测试结果尚未回传。`,
  }
}

function initGitRepo(dir: string, label: string, visualAtlas = false): void {
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]): void => {
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'f056-e2e',
        GIT_AUTHOR_EMAIL: 'f056@example.invalid',
        GIT_COMMITTER_NAME: 'f056-e2e',
        GIT_COMMITTER_EMAIL: 'f056@example.invalid',
      },
    })
  }
  git('init', '-q', '-b', 'main')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(path.join(dir, 'README.md'), `# ${label}\n`)
  if (visualAtlas) {
    writeFileSync(path.join(dir, 'payments.ts'), paymentV2)
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'atlas-store', private: true }, null, 2))
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
}

export async function createProjectPair(page: Page, rootDir: string, tag: string, visual = false) {
  const dirA = path.join(rootDir, visual ? 'atlas-store' : 'repo-a')
  const dirB = path.join(rootDir, visual ? 'orkest' : 'repo-b')
  initGitRepo(dirA, `Project-A-${tag}`, visual)
  initGitRepo(dirB, `Project-B-${tag}`)

  const projectA = await createProjectDirect(page, visual ? 'Atlas 商城' : `项目A-${tag}`, dirA)
  const projectB = await createProjectDirect(page, visual ? 'Orkest' : `项目B-${tag}`, dirB)

  if (visual) {
    const docs = path.join(rootDir, 'lumen-docs')
    initGitRepo(docs, 'Lumen 文档')
    await createProjectDirect(page, 'Lumen 文档', docs)
  }
  return { projectA, projectB }
}

export async function createProjectChat(page: Page, projectA: ProjectRow | undefined, body: string) {
  const comboRef = await firstComboRef(page)
  const key = randomUUID()
  const soloRes = await callRemote<{ room?: { room_id: string }; send?: { dispatches?: readonly { dispatch_id: string }[] }; ok?: false; code?: string; message?: string }>(page, 'orkestRooms/startRoom', {
    input: {
      body,
      ...(projectA === undefined ? {} : { projectId: projectA.project_id }),
      mentions: [{ comboRef }],
      mode: 'discuss',
      clientMessageId: key,
      idempotencyKey: key,
    },
  })
  assert.ok(soloRes.room !== undefined, `建独立会话失败：${JSON.stringify(soloRes)}`)
  const soloDispatchId = soloRes.send?.dispatches?.[0]?.dispatch_id
  if (soloDispatchId !== undefined) await waitTerminal(page, soloRes.room.room_id, soloDispatchId)

  return soloRes.room.room_id
}

/** 建立 F056 设计 §8 的统一双项目基础夹具（项目 A、项目 B、未归属任务、归档任务与 A 下独立会话）。 */
export async function createDualProjectFixture(page: Page, tag = randomUUID().slice(0, 8)): Promise<DualProjectFixture> {
  const rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), `orkest-f056-${tag}-`)))
  const { projectA, projectB } = await createProjectPair(page, rootDir, tag)
  const goalA = `F056-A-主任务-${tag}`
  const goalB = `F056-B-紧急任务-${tag}`
  const goalUnowned = `F056-未归属任务-${tag}`
  const goalArchivedA = `F056-A-已归档任务-${tag}`

  const createdA = await createTaskDirect(page, goalA, projectA.project_id)
  const createdB = await createTaskDirect(page, goalB, projectB.project_id)
  const createdUnowned = await createTaskDirect(page, goalUnowned)
  const createdArchivedA = await createTaskDirect(page, goalArchivedA, projectA.project_id)
  await archiveTaskDirect(page, createdArchivedA.task.task_id)

  const soloRoomA = await createProjectChat(page, projectA, `F056-A-独立会话-${tag}`)
  return {
    rootDir,
    projectA,
    projectB,
    taskA: { taskId: createdA.task.task_id, roomId: createdA.room.room_id, goal: goalA },
    taskB: { taskId: createdB.task.task_id, roomId: createdB.room.room_id, goal: goalB },
    unownedTask: { taskId: createdUnowned.task.task_id, roomId: createdUnowned.room.room_id, goal: goalUnowned },
    archivedTaskA: { taskId: createdArchivedA.task.task_id, roomId: createdArchivedA.room.room_id, goal: goalArchivedA },
    soloRoomA,
    cleanup() { rmSync(rootDir, { recursive: true, force: true }) },
  }
}

/** 经 Remote 给指定 Room 发出同派工双审批请求（`[approval-pair]`）并返回派工 id。 */
export async function triggerApprovalPair(page: Page, roomId: string, label: string): Promise<string> {
  return sendVia(page, roomId, { body: `[approval-pair] ${label}`, comboRef: FULL, mode: 'implement' })
}

/** 轮询 Core `orkestProjection/actionInbox` 直到出现至少 `minCount` 条待答审批并返回列表。 */
export async function waitActionInboxApprovals(page: Page, roomId: string, minCount: number, timeoutMs = 20_000): Promise<readonly { readonly executionId: string; readonly requestId: string; readonly dispatchId: string }[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const entries = await callRemote<readonly { readonly roomId?: string; readonly code?: string; readonly approvals?: readonly { readonly executionId: string; readonly requestId: string; readonly dispatchId: string }[] }[]>(page, 'orkestProjection/actionInbox', { _input: {} })
    const found = entries.filter(e => e.roomId === roomId && e.code === 'waiting_approval').flatMap(e => e.approvals ?? [])
    if (found.length >= minCount) return found
    assert.ok(Date.now() < deadline, `Room ${roomId} 未在 ${String(timeoutMs)}ms 内产生 ${String(minCount)} 条待答审批，当前 ${String(found.length)} 条`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/**
 * 造设计 §8 的验收 + 两版本交付夹具：
 * - 两条有效主张（claim1 已独立验证，claim2 缺证据未验证）；
 * - 一条未关闭主要发现（major）；
 * - 同一路径 `deliverable.md` 两个不同内容的版本（v1、v2）。
 */
export async function seedEvidenceAndVersionsFixture(page: Page, taskId: string, roomId: string, prepare?: (turn: DeliveryTurn | undefined) => Promise<void>): Promise<{
  readonly claim1: string
  readonly claim2: string
  readonly implV1DispatchId: string
  readonly implV2DispatchId: string
  readonly verifyDispatchId: string
}> {
  const claim1 = await createClaim(page, taskId, prepare ? '同一订单不能重复扣款' : 'F056 主张一：实现导出正确文档')
  const claim2 = await createClaim(page, taskId, prepare ? '并发请求只产生一笔扣款' : 'F056 主张二：待补充边界验证')
  const markers = '[output:payments.ts] [output:test-report.md]'
  async function deliver(revision: 1 | 2, body: string, answer: string) {
    const files = sampleDelivery(revision)
    // 第二版交付后仍需检视。F062 的 `done` 会结束开发实例，因此由替身成员明确交接检视。
    await prepare?.({ markers: revision === 2 ? `${markers} [handoff:e2e-limited:verify]` : markers, answer, files })
    const id = await sendVia(page, roomId, {
      body: prepare ? body : `[output:deliverable.md] 产出第${revision === 1 ? '一' : '二'}版交付件`,
      comboRef: FULL, mode: 'implement',
    })
    assert.equal((await waitTerminal(page, roomId, id)).state, 'settled')
    if (prepare) {
      // 派工已结算时 Artifact 可能仍在登记，下一步切换夹具时间前先等两个文件落定。
      const deadline = Date.now() + 30_000
      for (;;) {
        const listing = await callRemote<ArtifactListView | ArtifactsNotReady>(page, 'orkestArtifacts/list', { input: { taskId } })
        if ('artifacts' in listing && Object.keys(files).every(file => listing.artifacts.some(artifact =>
          artifact.path === file && artifact.revisions.some(r => r.rev === revision && r.dispatchId === id)))) break
        assert.ok(Date.now() < deadline, `派工 ${id} 的第 ${String(revision)} 版交付文件尚未登记`)
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    }
    return id
  }
  try {
    const implV1DispatchId = await deliver(1, '定位重复扣款原因', '已复现重复扣款。两次回调使用了不同的请求 ID，未命中原有去重逻辑。')
    const implV2DispatchId = await deliver(2, '按订单号做幂等处理，补上集成测试。请同时检视并发扣款的风险。',
      '已把订单号作为幂等键，并补上连续提交的回归测试。单元测试 18 项全部通过，集成测试还需要访问本地数据库。')
    await prepare?.({
      markers: `[claim-pass:${claim1}@1] [finding:并发请求可能重复扣款\n两个请求同时读到未支付状态时，仍可能分别发起扣款。建议先用唯一约束锁定订单号，再调用支付网关。]`,
      answer: '两个请求同时读到未支付状态时，仍可能分别发起扣款。建议先用唯一约束锁定订单号，再调用支付网关。',
    })
    // 原稿检视的是第二版实现。通过服务返回的组合实例续派，避免把检视记到新开的第三个实例里。
    let comboInstanceId = 'new'
    if (prepare) {
      const view = await callRemote<{ comboInstances: { id: string; dispatchIds: string[]; nextBehavior?: string }[] }>(page, 'orkestProjection/roomView', { input: { roomId } })
      const implementation = view.comboInstances.find(i => i.dispatchIds.includes(implV2DispatchId))
      assert.ok(implementation, '第二版交付缺少开发实例')
      assert.equal(implementation.nextBehavior, 'verify', '第二版交付应留在等候检视的开发实例')
      comboInstanceId = implementation.id
    }
    const verifyDispatchId = await sendVia(page, roomId, {
      body: prepare ? '请独立检视并发扣款的风险。' : `[claim-pass:${claim1}@1] [finding:F056-主要发现-边界输入未处理] 独立检视第一版`,
      comboRef: LIMITED, mode: 'verify', subjectDispatchId: prepare ? implV2DispatchId : implV1DispatchId, comboInstanceId,
    })
    assert.equal((await waitTerminal(page, roomId, verifyDispatchId)).state, 'settled')
    return { claim1, claim2, implV1DispatchId, implV2DispatchId, verifyDispatchId }
  } finally {
    await prepare?.(undefined)
  }
}

/** 直调将独立会话转换为任务（模拟断连期间另一端发起的转换）。 */
export async function convertSoloToTaskDirect(page: Page, roomId: string, goal: string): Promise<{ readonly taskId: string }> {
  const res = await callRemote<{ task?: { task_id: string }; ok?: false; code?: string; message?: string }>(page, 'orkestRooms/linkToNewTask', {
    input: { roomId, goal, idempotencyKey: randomUUID() },
  })
  assert.ok(res.task !== undefined, `linkToNewTask 失败：${JSON.stringify(res)}`)
  return { taskId: res.task.task_id }
}

/** 构造一条独立的无项目会话（供原生/未归属对照使用）。 */
export async function seedUnownedSoloRoom(page: Page, label: string): Promise<string> {
  return startSoloRoom(page, label)
}
