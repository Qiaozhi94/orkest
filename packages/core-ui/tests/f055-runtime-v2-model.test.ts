/**
 * F055 T004 / T007（AC-001..AC-008；F055-DOC-020）：
 * 新运行时工作面纯视图模型单元测试。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DrainingBlockerView, RuntimeManagementView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import {
  accountDisplayLabelOf,
  accountRemoveConfirmInfoOf,
  buildRuntimeV2ViewModel,
  drainingHeadlineOf,
  isModelRecommendableInView,
} from '../src/client/views/runtime-v2/model.ts'
import { createMonotonicLoader, mergeFamilyActivities } from '../src/client/views/runtime-v2/activity-model.ts'

function baseView(executors: RuntimeView['executors']): RuntimeView {
  return {
    observedAt: 1_790_000_000_000,
    probing: false,
    machine: { hostname: 'dev-host', kind: 'local', state: 'online', processCount: 0, recycledCount: 0, snapshotStore: { root: '/tmp/snap', bytes: 0 } },
    native: { available: true, defaultRoute: 'dsh-native//deepseek/v4', routes: [], unlisted: [] },
    executors,
  }
}

test('F055 AC-001/AC-002：在线/离线/待核验严格互斥，顶层仅概览与在线家族，原生统一称 DeepSeek Harness', () => {
  const view = baseView([
    { executorId: 'dsh-native', displayName: 'dsh', online: true, auth: { mode: 'cli_login', state: 'signed_in' } },
    { executorId: 'codex', displayName: 'Codex', online: true, auth: { mode: 'cli_login', state: 'signed_in' } },
    { executorId: 'codex-work', displayName: 'Codex 工作', online: false, auth: { mode: 'cli_login', state: 'signed_out' }, reason: '未登录' },
    { executorId: 'opencode', displayName: 'OpenCode', online: false, stateUnknown: true },
    { executorId: 'zcode', displayName: 'zcode', online: false, reason: '缺少二进制' },
  ] as unknown as RuntimeView['executors'])

  const vm = buildRuntimeV2ViewModel({ view })
  assert.deepEqual(vm.online.map(f => f.familyId), ['dsh-native', 'codex'])
  assert.equal(vm.online[0]?.label, 'DeepSeek Harness')
  assert.deepEqual(vm.pending.map(f => f.familyId), ['opencode'])
  assert.deepEqual(vm.offline.map(f => f.familyId), ['zcode'])
  // 顶层仅含 overview + 在线家族，离线与待核验均不占页签
  assert.deepEqual(vm.tabs.map(t => t.value), ['overview', 'dsh-native', 'codex'])
})

test('F055-DOC-020 (1)：单账号移除确认框始终单列稳定账号 ID，无论是否存在同名账号', () => {
  const info = accountRemoveConfirmInfoOf({
    familyId: 'codex',
    accountId: 'gpt-5x',
    executorId: 'codex-gpt-5x',
    profileName: '唯一账号名',
    bindingDir: '/home/u/.dsh/orkest/codex-accounts/gpt-5x',
  })
  assert.match(info.idLine, /codex-gpt-5x/)
  assert.match(info.idLine, /gpt-5x/)

  // 列表中仅同名时追加 ID
  const sibs = [
    { profileName: '研发号', accountId: 'a' },
    { profileName: '研发号', accountId: 'b' },
    { profileName: '唯一号', accountId: 'c' },
  ]
  assert.equal(accountDisplayLabelOf(sibs[0]!, sibs), '研发号（a）')
  assert.equal(accountDisplayLabelOf(sibs[2]!, sibs), '唯一号')
})

test('F055-DOC-020 (2)：仅有退出中进程且执行数为 0 时，标题与即时反馈显示「等待账号进程退出」而非等待 0 个执行', () => {
  const onlyExiting: readonly DrainingBlockerView[] = [
    { id: 'exiting:gpt-5x', kind: 'account_exiting', familyId: 'codex', accountId: 'gpt-5x', executorId: 'codex-gpt-5x', stoppable: false, waitReason: '等待退出' },
  ]
  const h1 = drainingHeadlineOf(onlyExiting)
  assert.equal(h1.title, '等待账号进程退出')
  assert.equal(h1.toast, '等待账号进程退出')
  assert.equal(h1.executionCount, 0)
  assert.equal(h1.exitingCount, 1)

  const mixed: readonly DrainingBlockerView[] = [
    ...onlyExiting,
    { id: 'exec:e1', kind: 'execution', familyId: 'codex', accountId: 'default', executorId: 'codex', executionId: 'e1', stoppable: true },
  ]
  const h2 = drainingHeadlineOf(mixed)
  assert.equal(h2.title, '等待 1 个在途执行结算')
  assert.match(h2.toast, /1 个在途执行.*1 个账号进程退出/)
})

test('F055 AC-004/AC-008：已移除家族墓碑不出现在概览/页签，模型级推荐参与规则按账号精确匹配', () => {
  const view = baseView([
    { executorId: 'codex', displayName: 'Codex', online: true, auth: { mode: 'cli_login', state: 'signed_in' } },
  ] as unknown as RuntimeView['executors'])
  const management: RuntimeManagementView = {
    runtimeId: 'local',
    manifestStatus: 'ready',
    accessMode: 'full',
    families: [{
      familyId: 'codex', state: 'removed', generation: 1, revision: 2, accounts: [], blockers: [], cleanupResults: [], updatedAt: '2026-12-20T00:00:00Z',
      actions: {} as RuntimeManagementView['families'][number]['actions'],
    }],
    modelRecommendRules: [{ ruleId: 'm1', executorId: 'codex', modelId: 'gpt-6.2-astra', recommendable: false, updatedAt: '2026-12-20T00:00:00Z' }],
  }
  const vm = buildRuntimeV2ViewModel({ view, management })
  assert.equal(vm.allFamilies.length, 0)
  assert.deepEqual(vm.removedFamilyIds, ['codex'])
  assert.equal(vm.empty, true)
  assert.equal(isModelRecommendableInView(vm.modelRecommendRules, 'codex', 'gpt-6.2-astra'), false)
  assert.equal(isModelRecommendableInView(vm.modelRecommendRules, 'codex-gpt-5x', 'gpt-6.2-astra'), true)
})

test('F055-CODE-012：同标题同名双账号逆序返回时按稳定身份精确合并内存、停止、会话与阶段，且丢弃乱序旧管理响应', async () => {
  const view = baseView([
    {
      executorId: 'codex-a',
      displayName: '研发号',
      online: true,
      auth: { mode: 'cli_login', state: 'signed_in' },
      inflight: [
        { executionId: 'ex-a1', dispatchId: 'dp-a1', roomId: 'room-a1', sessionId: 'sess-a1', title: '修复构建', participantId: 'p-a', comboLabel: 'Codex · high', observedState: 'running' },
      ],
      memberProcesses: [
        { sessionId: 'sess-a2-idle', state: 'idle', rssBytes: 111_000_000, recyclable: true, title: '旧会话' },
        { sessionId: 'sess-a1', state: 'running', rssBytes: 222_000_000, recyclable: false, roomId: 'room-a1', title: '修复构建', participantId: 'p-a' },
      ],
    },
    {
      executorId: 'codex-b',
      displayName: '研发号',
      online: true,
      auth: { mode: 'cli_login', state: 'signed_in' },
      inflight: [
        { executionId: 'ex-b1', dispatchId: 'dp-b1', roomId: 'room-b1', sessionId: 'sess-b1', title: '修复构建', participantId: 'p-b', comboLabel: 'Codex · low', observedState: 'waiting_approval' },
      ],
      memberProcesses: [
        { sessionId: 'sess-b1', state: 'running', rssBytes: 555_000_000, recyclable: false, roomId: 'room-b1', title: '修复构建', participantId: 'p-b' },
      ],
    },
  ] as unknown as RuntimeView['executors'])
  const management: RuntimeManagementView = {
    runtimeId: 'local',
    manifestStatus: 'ready',
    accessMode: 'full',
    families: [{
      familyId: 'codex', state: 'attached', generation: 1, revision: 1,
      accounts: [
        { familyId: 'codex', accountId: 'a', executorId: 'codex-a', profileName: '研发号', deployment: 'cloud', requiresReauth: false, retired: false, exiting: false, updatedAt: '2026-12-20T00:00:00Z' },
        { familyId: 'codex', accountId: 'b', executorId: 'codex-b', profileName: '研发号', deployment: 'cloud', requiresReauth: false, retired: false, exiting: false, updatedAt: '2026-12-20T00:00:00Z' },
      ],
      blockers: [], cleanupResults: [], updatedAt: '2026-12-20T00:00:00Z',
      actions: {} as RuntimeManagementView['families'][number]['actions'],
    }],
    modelRecommendRules: [],
  }
  const vm = buildRuntimeV2ViewModel({ view, management })
  const codex = vm.allFamilies.find(f => f.familyId === 'codex')!
  const rows = mergeFamilyActivities(codex)

  assert.equal(rows.length, 3, '2 条已合并执行进程行 + 1 条空闲进程行')
  const rowA = rows.find(r => r.executionId === 'ex-a1')!
  const rowB = rows.find(r => r.executionId === 'ex-b1')!
  assert.equal(rowA.kind, 'execution_with_process')
  assert.equal(rowA.rssBytes, 222_000_000)
  assert.equal(rowA.dispatchId, 'dp-a1')
  assert.equal(rowA.roomId, 'room-a1')
  assert.equal(rowA.observedState, 'running')
  assert.equal(rowA.accountLabel, '研发号（a）')

  assert.equal(rowB.kind, 'execution_with_process')
  assert.equal(rowB.rssBytes, 555_000_000)
  assert.equal(rowB.dispatchId, 'dp-b1')
  assert.equal(rowB.roomId, 'room-b1')
  assert.equal(rowB.observedState, 'waiting_approval')
  assert.equal(rowB.accountLabel, '研发号（b）')

  // 乱序响应丢弃验证
  const loader = createMonotonicLoader<number>()
  let applied = 0
  let resolveSlow!: (v: number) => void
  const pSlow = loader.run(() => new Promise<number>(r => { resolveSlow = r }), v => { applied = v })
  const pFast = loader.run(async () => 2, v => { applied = v })
  await pFast
  assert.equal(applied, 2)
  resolveSlow(1)
  await pSlow
  assert.equal(applied, 2, '后到达的旧请求绝不可覆盖新管理读数')
})

test('F055-CODE-012 R2：同执行器同会话存在两条冲突进程与一条执行时，禁止静默合并和丢弃，全部保留为 3 条独立行', () => {
  const view = baseView([
    {
      executorId: 'codex',
      displayName: 'Codex',
      online: true,
      auth: { mode: 'cli_login', state: 'signed_in' },
      inflight: [
        { executionId: 'ex-dup', dispatchId: 'dp-dup', roomId: 'room-dup', sessionId: 'sess-shared', title: '冲突任务', comboLabel: 'Codex · high', observedState: 'running' },
      ],
      memberProcesses: [
        { sessionId: 'sess-shared', state: 'running', rssBytes: 101_000_000, recyclable: false, roomId: 'room-dup', title: '进程A' },
        { sessionId: 'sess-shared', state: 'idle', rssBytes: 102_000_000, recyclable: true, roomId: 'room-dup', title: '进程B' },
      ],
    },
  ] as unknown as RuntimeView['executors'])
  const vm = buildRuntimeV2ViewModel({ view })
  const codex = vm.allFamilies.find(f => f.familyId === 'codex')!
  const rows = mergeFamilyActivities(codex)

  assert.equal(rows.length, 3, '1 条独立执行行 + 2 条独立冲突进程行，绝不可静默合并或丢弃第二条进程')
  assert.equal(rows.filter(r => r.kind === 'execution_only').length, 1)
  const procRows = rows.filter(r => r.kind === 'process_only')
  assert.equal(procRows.length, 2)
  assert.deepEqual(procRows.map(r => r.rssBytes).sort((a, b) => (a ?? 0) - (b ?? 0)), [101_000_000, 102_000_000])
  assert.equal(new Set(rows.map(r => r.rowKey)).size, 3, '每条保留行必须有唯一 rowKey')
})
