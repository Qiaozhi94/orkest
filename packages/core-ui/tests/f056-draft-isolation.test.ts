/**
 * F056-CODE-005 / 006 / 007 / 008 / 010 / 027 回归测试：草稿隔离、旧稿迁移、明确项目阻断与入口记忆隔离。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  bumpRoomDraftRevision,
  completeRoomDraftSend,
  missingPickedTargetReasonOf,
  patchRoomDraftState,
  readRoomDraft,
  readRoomDraftState,
  resolvePickedTargets,
  writeRoomDraft,
} from '../src/client/views/room-draft-store.ts'
import { PROJECT_CHOICE_COPY, chipTextOf, explicitWantedProjectOf, projectBlockerOf, selectedProjectOf } from '../src/client/views/new-entry/project-choice-model.ts'
import { REMEMBER_EXISTING_KEY, REMEMBER_KEY, REMEMBER_SOLO_KEY, readRemembered, rememberKeyOf, writeRemembered } from '../src/client/views/task/new-task-model.ts'
import { rememberedExistingTargetOf, rememberExistingWorkCombo } from '../src/client/views/composer-model.ts'
import { draftRoomKeyOf } from '../src/client/views/task/room-draft.ts'
import {
  AttachmentDraftStore,
  LEGACY_SOLO_DRAFT_KEY,
  LEGACY_TASK_DRAFT_KEY,
  draftTargetScopeOf,
  migrateLegacyDraft,
  migrateProjectDraft,
  readDraft,
  readLegacyDraftEntry,
  writeDraft,
} from '../src/client/views/new-entry/new-entry-draft.ts'

class MemoryStorage {
  readonly data = new Map<string, string>()
  getItem(k: string): string | null { return this.data.get(k) ?? null }
  setItem(k: string, v: string): void { this.data.set(k, v) }
  removeItem(k: string): void { this.data.delete(k) }
}

test('F056-CODE-005：不同任务的「＋ 新会话」草稿室键互不相同，写入任务 A 绝不串入任务 B', () => {
  const keyA = draftRoomKeyOf('tsk_A')
  const keyB = draftRoomKeyOf('tsk_B')
  assert.notEqual(keyA, keyB)
  writeRoomDraft(keyA, 'private A draft')
  writeRoomDraft(keyB, '')
  assert.equal(readRoomDraft(keyA), 'private A draft')
  assert.equal(readRoomDraft(keyB), '')
  writeRoomDraft(keyA, '')
})

test('F056-CODE-006：新建页正文与附件同时按全局范围与手选项目隔离，不同项目同名附件互不串用', () => {
  const s = new MemoryStorage()
  const store = new AttachmentDraftStore()
  const scopeA = draftTargetScopeOf('all', 'prj_A')
  const scopeB = draftTargetScopeOf('all', 'prj_B')
  assert.notEqual(scopeA, scopeB)
  assert.equal(draftTargetScopeOf('prj_A', undefined), 'unowned', '在项目范围内手选不归属项目应落入独立草稿键')

  writeDraft(s, { kind: 'task' }, 'body A', scopeA)
  writeDraft(s, { kind: 'task' }, 'body B', scopeB)
  store.write({ kind: 'task' }, [{ name: 'same.txt', bytes: 6, text: 'from-A' }], scopeA)
  store.write({ kind: 'task' }, [{ name: 'same.txt', bytes: 6, text: 'from-B' }], scopeB)

  assert.equal(readDraft(s, { kind: 'task' }, scopeA), 'body A')
  assert.equal(readDraft(s, { kind: 'task' }, scopeB), 'body B')
  assert.equal(store.read({ kind: 'task' }, scopeA)[0]?.text, 'from-A')
  assert.equal(store.read({ kind: 'task' }, scopeB)[0]?.text, 'from-B')

  store.clear({ kind: 'task' }, scopeA)
  assert.equal(store.read({ kind: 'task' }, scopeA).length, 0)
  assert.equal(store.read({ kind: 'task' }, scopeB)[0]?.text, 'from-B')
})

test('F056-CODE-007：识别主分支真实旧键（new-task / solo）与 v1 键；目标冲突或写入失败绝不删旧键', () => {
  const s = new MemoryStorage()
  // 主分支纯文本写入真实旧键
  s.setItem(LEGACY_TASK_DRAFT_KEY, 'OLD task draft')
  s.setItem(LEGACY_SOLO_DRAFT_KEY, 'OLD solo draft')

  // v2 读写不会把真实旧键误当全部范围现用草稿
  assert.equal(readDraft(s, { kind: 'task' }, 'all'), '')
  assert.equal(readDraft(s, { kind: 'room' }, 'all'), '')
  assert.equal(readLegacyDraftEntry(s, { kind: 'task' })?.key, LEGACY_TASK_DRAFT_KEY)
  assert.equal(readLegacyDraftEntry(s, { kind: 'task' })?.body, 'OLD task draft')
  assert.equal(readLegacyDraftEntry(s, { kind: 'room' })?.key, LEGACY_SOLO_DRAFT_KEY)
  assert.equal(readLegacyDraftEntry(s, { kind: 'room' })?.body, 'OLD solo draft')

  // 目标已有不同文字时：fill 返回 conflict 且绝不删旧键
  writeDraft(s, { kind: 'task' }, 'existing draft in A', 'prj_A')
  const conflict = migrateLegacyDraft(s, { kind: 'task' }, 'prj_A', 'fill')
  assert.equal(conflict.ok, false)
  if (!conflict.ok) assert.equal(conflict.status, 'conflict')
  assert.equal(s.getItem(LEGACY_TASK_DRAFT_KEY), 'OLD task draft', '冲突时旧键必须保留')
  assert.equal(readDraft(s, { kind: 'task' }, 'prj_A'), 'existing draft in A', '冲突时不覆盖目标')

  // 写入失败时：绝不删旧键
  const failWriteStorage = {
    getItem: (k: string) => s.getItem(k),
    setItem: () => { throw new Error('QuotaExceeded') },
    removeItem: (k: string) => { s.removeItem(k) },
  }
  const failed = migrateLegacyDraft(failWriteStorage, { kind: 'task' }, 'prj_B', 'fill')
  assert.equal(failed.ok, false)
  if (!failed.ok) assert.equal(failed.status, 'write_failed')
  assert.equal(s.getItem(LEGACY_TASK_DRAFT_KEY), 'OLD task draft', '写入失败时旧键必须保留')

  // 确认覆盖迁入后：目标得到旧稿，且旧键被清理
  const migrated = migrateLegacyDraft(s, { kind: 'task' }, 'prj_A', 'overwrite')
  assert.equal(migrated.ok, true)
  assert.equal(readDraft(s, { kind: 'task' }, 'prj_A'), 'OLD task draft')
  assert.equal(s.getItem(LEGACY_TASK_DRAFT_KEY), null)
  // 独立会话的旧键仍不受影响
  assert.equal(s.getItem(LEGACY_SOLO_DRAFT_KEY), 'OLD solo draft')

  // Round 2 反例：纯文本旧键中存入合法 JSON（如 {"body":"part","extra":123}）与代码片段，迁移必须逐字原样保留绝不截断
  const jsonPayload = '{"body":"part","extra":123}'
  s.setItem(LEGACY_TASK_DRAFT_KEY, jsonPayload)
  assert.equal(readLegacyDraftEntry(s, { kind: 'task' })?.body, jsonPayload)
  const jsonMigrated = migrateLegacyDraft(s, { kind: 'task' }, 'prj_json', 'fill')
  assert.equal(jsonMigrated.ok, true)
  assert.equal(readDraft(s, { kind: 'task' }, 'prj_json'), jsonPayload, '合法 JSON 正文迁移后必须逐字一致，绝不截断为 part')
  assert.equal(s.getItem(LEGACY_TASK_DRAFT_KEY), null)

  const codeSnippet = '{\n  "body": "keep-all",\n  "fn": "() => 42"\n}'
  s.setItem(LEGACY_SOLO_DRAFT_KEY, codeSnippet)
  const codeMigrated = migrateLegacyDraft(s, { kind: 'room' }, 'prj_code', 'fill')
  assert.equal(codeMigrated.ok, true)
  assert.equal(readDraft(s, { kind: 'room' }, 'prj_code'), codeSnippet, '代码片段迁移必须逐字一致')
  assert.equal(s.getItem(LEGACY_SOLO_DRAFT_KEY), null)
})

test('F056-CODE-008：有明确目标项目意图时，读取失败或项目归档/缺失一律阻断提交（严禁静默无项目创建）', () => {
  // 无明确项目意图时保持原约定：失败不阻断
  assert.equal(projectBlockerOf({ status: 'failed' }), undefined)
  assert.equal(projectBlockerOf({ status: 'failed' }, undefined, undefined), undefined)

  // 有明确项目意图（如全局范围锁定项目 A 或手选项目 A）且读取失败 → 阻断
  assert.equal(projectBlockerOf({ status: 'failed' }, 'prj_A', undefined), PROJECT_CHOICE_COPY.explicitFailedBlocker)
  assert.match(chipTextOf({ status: 'failed' }, undefined, 'prj_A'), /读取失败/u)

  // 有明确项目意图但项目已归档或不在列表 → selectedId=undefined → 阻断
  const archivedList = [{ project_id: 'prj_A', state: 'archived' as const }]
  const selectedArchived = selectedProjectOf('prj_A', archivedList)
  assert.equal(selectedArchived, undefined)
  assert.equal(projectBlockerOf({ status: 'ready', projects: archivedList as never }, 'prj_A', selectedArchived), PROJECT_CHOICE_COPY.explicitInvalidBlocker)
  assert.match(chipTextOf({ status: 'ready', projects: archivedList as never }, selectedArchived, 'prj_A'), /已失效/u)

  // 明确项目有效且 active → 放行
  const activeList = [{ project_id: 'prj_A', state: 'active' as const, title: 'Project A' }]
  const selectedActive = selectedProjectOf('prj_A', activeList)
  assert.equal(selectedActive, 'prj_A')
  assert.equal(projectBlockerOf({ status: 'ready', projects: activeList as never }, 'prj_A', selectedActive), undefined)

  // Round 2 反例：在 all 范围恢复 lastProject='missing-A' 且该归属下有草稿 'held-by-A' → 必须判定为明确项目意图并阻断
  const explicitFromRestored = explicitWantedProjectOf({
    scope: 'all',
    manualPick: undefined,
    wanted: 'missing-A',
    hasRestoredDraftForWanted: true,
  })
  assert.equal(explicitFromRestored, 'missing-A')
  assert.equal(projectBlockerOf({ status: 'ready', projects: activeList as never }, explicitFromRestored, undefined), PROJECT_CHOICE_COPY.explicitInvalidBlocker)
  assert.equal(projectBlockerOf({ status: 'failed' }, explicitFromRestored, undefined), PROJECT_CHOICE_COPY.explicitFailedBlocker)

  // 无保存草稿的过期 lastProject 保持原约定回退不选；用户显式迁入「不归属项目」后（manualPick='none'）放行
  assert.equal(explicitWantedProjectOf({ scope: 'all', manualPick: undefined, wanted: 'missing-A', hasRestoredDraftForWanted: false }), undefined)
  assert.equal(explicitWantedProjectOf({ scope: 'all', manualPick: 'none', wanted: undefined, hasRestoredDraftForWanted: false }), undefined)
})

test('F056-CODE-010：切页重挂载恢复正文/收件人/模式/实例/重试键，旧回执迟到不得清空已修改的新稿', () => {
  const roomId = 'rm_code010_test'
  const targets = [
    { key: 'p:lead', label: 'Lead' },
    { key: 'p:member2', label: 'Member 2' },
  ]

  // 1. 手选非主理人、行为、推荐关联（implement）、材料剥离、实例与正文，并记录发送时的幂等草稿键与共享版本
  const draftSnap = { key: 'k1', id: 'cmsg_retry_010' }
  const s1 = patchRoomDraftState(roomId, {
    body: '发给非主理人',
    pickedKeys: ['p:member2'],
    chosenMode: 'execute',
    draftMode: 'implement',
    linked: 'dsp_rec_010',
    briefDroppedFor: 'dsp_rec_old',
    instance: 'inst_2',
    draft: draftSnap,
  })
  const submittedRevision = s1.revision

  // 2. 模拟卸载后重新挂载（如从另一任务或验证页切回会话页）：完整状态（含推荐关联与 implement 行为模式）全部恢复，绝不退回 verify
  const restored = readRoomDraftState(roomId)
  assert.equal(restored.body, '发给非主理人')
  assert.deepEqual(resolvePickedTargets(restored.pickedKeys, targets)?.map(t => t.key), ['p:member2'])
  assert.equal(restored.chosenMode, 'execute')
  assert.equal(restored.draftMode, 'implement', '切任务往返后推荐行为必须保持 implement，绝不变成 verify')
  assert.equal(restored.linked, 'dsp_rec_010', '切任务往返后推荐关联必须保留')
  assert.equal(restored.briefDroppedFor, 'dsp_rec_old', '材料移除标记必须保留')
  assert.equal(restored.instance, 'inst_2')
  assert.equal(restored.draft?.id, 'cmsg_retry_010', '切页重发复用同一 clientMessageId')

  // 2b. 若原草稿收件人已离开/消失，必须返回明确重新确认提示，严禁静默漂移回主理人
  assert.equal(missingPickedTargetReasonOf(restored.pickedKeys, targets), undefined)
  const legacy = ['p:lead', 'p:member2']
  assert.equal(resolvePickedTargets(legacy, targets), undefined)
  assert.match(missingPickedTargetReasonOf(legacy, targets) ?? '', /重新选择一位成员/u)
  assert.equal(resolvePickedTargets(legacy, targets.slice(0, 1)), undefined, '不能把旧多人草稿转给剩余的一人')
  assert.match(missingPickedTargetReasonOf(restored.pickedKeys, [{ key: 'p:lead', label: 'Lead' }]) ?? '', /重新确认/u)

  // 3. 发送回执尚未到达期间，用户在重挂载后编辑了新草稿
  bumpRoomDraftRevision(roomId)
  patchRoomDraftState(roomId, { body: '重挂载后编辑的新稿' }, false)

  // 4. 旧回执迟到：completeRoomDraftSend 返回 false，新稿绝不被清空
  assert.equal(completeRoomDraftSend(roomId, submittedRevision), false)
  assert.equal(readRoomDraftState(roomId).body, '重挂载后编辑的新稿')

  // 5. 针对最新版本发送成功：清空草稿
  const latestRev = readRoomDraftState(roomId).revision
  assert.equal(completeRoomDraftSend(roomId, latestRev), true)
  assert.equal(readRoomDraftState(roomId).body, '')
  assert.equal(readRoomDraftState(roomId).pickedKeys, undefined)
  assert.equal(readRoomDraftState(roomId).draft, undefined)
})

test('F056-CODE-027：三份组合记忆键（新建任务/新建独立会话/已有工作共享）互不串用，且按用户与环境维度隔离', () => {
  const s = new MemoryStorage()
  assert.equal(rememberKeyOf('task'), REMEMBER_KEY)
  assert.equal(rememberKeyOf('room'), REMEMBER_SOLO_KEY)
  assert.equal(rememberKeyOf('existing'), REMEMBER_EXISTING_KEY)
  assert.equal(new Set([REMEMBER_KEY, REMEMBER_SOLO_KEY, REMEMBER_EXISTING_KEY]).size, 3)

  // 同源下不同用户/环境（profileDir / dataRoot）必须隔离到不同键
  const envUserA = { profileDir: '/home/alice/.dsh', dataRoot: '/var/orkest/prod' }
  const envUserB = { profileDir: '/home/bob/.dsh', dataRoot: '/var/orkest/prod' }
  const envStagingA = { profileDir: '/home/alice/.dsh', dataRoot: '/var/orkest/staging' }

  const keyTaskA = rememberKeyOf('task', envUserA)
  const keySoloA = rememberKeyOf('room', envUserA)
  const keyExistA = rememberKeyOf('existing', envUserA)
  const keyTaskB = rememberKeyOf('task', envUserB)
  const keyExistStaging = rememberKeyOf('existing', envStagingA)
  assert.equal(new Set([keyTaskA, keySoloA, keyExistA, keyTaskB, keyExistStaging]).size, 5, '三桶与不同用户/环境必须全部隔离')

  writeRemembered(s, 'codex/acctA/gpt-5/high', keyTaskA)
  writeRemembered(s, 'claude/acctB/sonnet/low', keySoloA)
  rememberExistingWorkCombo('gemini/acctC/pro/medium', envUserA, s)
  assert.equal(readRemembered(s, keyTaskA), 'codex/acctA/gpt-5/high')
  assert.equal(readRemembered(s, keySoloA), 'claude/acctB/sonnet/low')
  assert.equal(readRemembered(s, keyExistA), 'gemini/acctC/pro/medium')
  assert.equal(readRemembered(s, keyTaskB), undefined, '切换用户身份后不继承另一用户的选择')
  assert.equal(readRemembered(s, keyExistStaging), undefined, '切换环境后不继承另一环境的选择')

  // 已有任务与会话共享 existing 桶：手选后另一无主理人房间优先命中该共享组合
  const targets = [
    { key: 'c:codex', comboRef: 'codex/acctA/gpt-5/high' },
    { key: 'c:gemini', comboRef: 'gemini/acctC/pro/medium' },
  ]
  assert.equal(rememberedExistingTargetOf(targets, envUserA, s)?.key, 'c:gemini')
  assert.equal(rememberedExistingTargetOf(targets, envUserB, s), undefined)
})

for (const context of [{ kind: 'task' }, { kind: 'room' }] as const) {
  test(`F056-CODE-032 ${context.kind}：覆盖确认绑定目标快照，失败保留原稿，刷新可读`, () => {
    const s = new MemoryStorage()
    const files = new AttachmentDraftStore()
    const body = '  held-by-A  '
    const source = [{ name: 'same', bytes: 1, text: 'A' }]
    const dest = [{ name: 'same', bytes: 1, text: 'B' }]
    writeDraft(s, context, body, 'A')
    files.write(context, source, 'A')
    const move = (confirmed?: string) => migrateProjectDraft(s, files, context, 'A', 'all', body, confirmed)
    const set = s.setItem.bind(s)
    s.setItem = () => { throw new Error('QuotaExceededError') }
    assert.equal(move().status, 'failed')
    assert.equal(readDraft(s, context, 'A'), body)
    assert.deepEqual(files.read(context, 'A'), source)
    s.setItem = (k, v) => set(k, v.trim())
    assert.equal(move().status, 'failed')
    assert.equal(readDraft(s, context, 'A'), body)
    s.setItem = set
    writeDraft(s, context, 'other', 'all')
    const first = move()
    assert.ok(first.status === 'conflict')
    assert.equal(readDraft(s, context, 'all'), 'other')
    writeDraft(s, context, body, 'all')
    files.write(context, dest, 'all')
    const second = move(first.snapshot)
    assert.ok(second.status === 'conflict')
    assert.deepEqual(files.read(context, 'all'), dest)
    assert.equal(move(second.snapshot).status, 'migrated')
    assert.equal(readDraft(s, context, 'all'), body)
    assert.equal(readDraft(s, context, 'A'), '')
    assert.deepEqual(files.read(context, 'all'), source)
    assert.deepEqual(files.read(context, 'A'), [])
  })
}
