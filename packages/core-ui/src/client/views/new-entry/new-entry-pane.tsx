/**
 * F038 T017 / T018（`FR-007` / `UX-003` / `AC-007`；design §2 / §6）—— 居中新建页（任务 / 独立会话两种上下文；任务内会话见 `task-room-new-pane.tsx`）：
 * 照 dsh 新会话页整组上下居中（BUG-20261031003；不再用 `RoomStage` 的上下两半）+ `HeroHeadline` + 输入框卡片（`new-entry-card.tsx`）。
 * 任务：发送 = `startTask`（建任务 + 首派）；独立会话：发送 = `startRoom`（带 `approvalTier`）。
 * 发送前零写入（附件只在浏览器里读）。F013：初始审批档经 `coreFacts()` 取 Core 的默认档，读回之前且没动过时显示「默认」、发送不带档。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-pane
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import type { ApprovalTier, StartOptions } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import { HERO_MAX_WIDTH } from '../../room-hero-model.ts'
import { HeroHeadline } from '../room-hero.tsx'
import { defaultComboOf, getComboMemoryScope, readRemembered, rememberKeyOf, setComboMemoryScope, writeRemembered } from '../task/new-task-model.ts'
import type { ComboMemoryScope } from '../task/new-task-model.ts'
import { NewEntryCard } from './new-entry-card.tsx'
import { bodyWithAttachments, mergeAttachments, rejectedNoticeOf, removeAttachment, taskStartTextOf } from './attachments.ts'
import type { Attachment } from './attachments.ts'
import { defaultAttachmentDrafts, draftTargetScopeOf, migrateLegacyDraft, migrateProjectDraft, readDraft, readLegacyDraftEntry, writeDraft } from './new-entry-draft.ts'
import { navigationState } from '../../navigation-state.ts'
import { NEW_ENTRY_COPY, behaviorForContext, behaviorOptionsOf, blockerOf, createKeyRing, newEntryCopy, pickerTierOf, taskStartOutcomeOf, tierChoiceOf, tierEditableOf } from './new-entry-model.ts'
import type { DefaultTierState, NewEntryBehavior } from './new-entry-model.ts'
import { useProjectChoice } from './project-choice.ts'
import { NO_PROJECT_ITEM, PROJECT_CHOICE_COPY, PROJECT_CHOICE_KEY, ROOM_PROJECT_CHOICE_KEY } from './project-choice-model.ts'
import { REPLACE_CONFIRM, fillQuickStart } from './quick-starts.ts'
import type { QuickStart } from './quick-starts.ts'
import { randomId } from '../../random-id.ts'

/** 整组上提的距离：标题与项目行在卡片之上、快捷起手在卡片之下，上提后输入卡片大致落在中线（BUG-20261031003）。 */
const NEW_ENTRY_LIFT_PX = 64

const storage = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

type OptionsState = { readonly status: 'loading' } | { readonly status: 'ready'; readonly value: StartOptions } | { readonly status: 'error'; readonly message: string }

/** 组合清单的读取；`reload` 在深度重读成功后再取一次（F040 UX-002：档位刷新）。 */
export function useOptions(store: WorkbenchStore): OptionsState & { readonly reload: () => void } {
  const [state, setState] = useState<OptionsState>({ status: 'loading' })
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    store.startOptions().then(value => { if (live) setState({ status: 'ready', value }) }, (e: unknown) => { if (live) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }) })
    return () => { live = false }
  }, [store, round])
  return { ...state, reload: () => { setRound(r => r + 1) } }
}

/** F013（DOC-010）/ F056-CODE-027：打开新建页即读一次 Core 的默认审批档与用户/环境维度标识。 */
function useDefaultTier(api: CoreApi): { readonly tier: DefaultTierState; readonly scope: ComboMemoryScope | undefined } {
  const [state, setState] = useState<DefaultTierState>({ status: 'loading' })
  const [scope, setScope] = useState<ComboMemoryScope | undefined>(() => getComboMemoryScope())
  useEffect(() => {
    let live = true
    api.coreFacts().then(f => {
      if (!live) return
      const nextScope: ComboMemoryScope = { profileDir: f.profileDir, dataRoot: f.dataRoot, workspace: f.workspace }
      setComboMemoryScope(nextScope)
      setScope(nextScope)
      setState({ status: 'ready', tier: f.defaultApprovalTier })
    }, () => { if (live) setState({ status: 'error' }) })
    return () => { live = false }
  }, [api])
  return { tier: state, scope }
}

export interface NewEntryResult { readonly roomId: string; readonly taskId?: string; readonly notice?: string }

/** 本页服务的两种上下文（任务内会话是另一个页：它要借 Composer 的派工适配）。 */
export type NewEntryPaneContext = { readonly kind: 'task' } | { readonly kind: 'room' }

/** 读文件为附件入参：太大的不读正文（照样走上限判定，省得把大文件读进内存）。 */
async function readFiles(files: readonly File[], maxBytes: number): Promise<{ name: string; bytes: number; text: string }[]> {
  return Promise.all(files.map(async f => ({ name: f.name, bytes: f.size, text: f.size > maxBytes ? '' : await f.text() })))
}

/** 居中新建页：`context.kind` 决定文案、动作与发送路径（任务 / 独立会话）。 */
export function NewEntryPane({ context, store, api, projects, onDone }: { context: NewEntryPaneContext; store: WorkbenchStore; api: CoreApi; projects?: ProjectsApi | undefined; onDone: (result: NewEntryResult) => void }): ReactNode {
  const copy = newEntryCopy(context)
  const nav = useSyncExternalStore(navigationState.subscribe, navigationState.get)
  const project = useProjectChoice(projects, storage, context.kind === 'room' ? ROOM_PROJECT_CHOICE_KEY : PROJECT_CHOICE_KEY, nav.scope)
  const projectId = project.selectedId
  const draftScope = draftTargetScopeOf(nav.scope, project.wantedId)
  const [goal, setGoal] = useState(() => readDraft(storage(), context, draftScope))
  const [legacyDraft, setLegacyDraft] = useState<string | undefined>(() => readLegacyDraftEntry(storage(), context)?.body)
  const [legacyConflict, setLegacyConflict] = useState(false)
  const [legacyNotice, setLegacyNotice] = useState<string | undefined>()
  const [pickedTier, setTier] = useState<ApprovalTier | undefined>()
  const { tier: facts, scope: comboScope } = useDefaultTier(api)
  const choice = tierChoiceOf(pickedTier, facts)
  const [behavior, setBehavior] = useState<NewEntryBehavior>('discuss')
  const [picked, setPicked] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [attachments, setAttachments] = useState<readonly Attachment[]>(() => defaultAttachmentDrafts.read(context, draftScope))
  const [attachNotice, setAttachNotice] = useState<string | undefined>()
  const activeScopeRef = useRef(draftScope)
  const fileReadGenRef = useRef(0)
  useEffect(() => {
    if (activeScopeRef.current === draftScope) return
    setConflict(undefined)
    activeScopeRef.current = draftScope
    fileReadGenRef.current += 1
    setGoal(readDraft(storage(), context, draftScope))
    setAttachments(defaultAttachmentDrafts.read(context, draftScope))
    setAttachNotice(undefined)
  }, [context.kind, draftScope])
  useEffect(() => {
    setPicked(undefined)
    setLegacyDraft(readLegacyDraftEntry(storage(), context)?.body)
    setLegacyConflict(false)
    setLegacyNotice(undefined)
  }, [context.kind])
  const handleLegacyMigrate = (mode: 'fill' | 'overwrite' | 'discard'): void => {
    const out = migrateLegacyDraft(storage(), context, draftScope, mode)
    if (!out.ok) {
      if (out.status === 'conflict') { setLegacyConflict(true); setLegacyNotice('当前目标已有草稿，请选择覆盖当前草稿或放弃旧稿（原旧稿已保留）。') }
      else { setLegacyNotice(out.message) }
      return
    }
    setGoal(out.body)
    setLegacyDraft(readLegacyDraftEntry(storage(), context)?.body)
    setLegacyConflict(false)
    setLegacyNotice(undefined)
  }
  const keyRing = useRef(createKeyRing(randomId))
  const options = useOptions(store)
  // 只有编辑才写回。切换归属的首帧仍持有上一份正文，不能用它覆盖目标。
  const editGoal = (text: string): void => {
    setGoal(text)
    writeDraft(storage(), context, text, draftScope)
  }
  const list = options.status === 'ready' ? options.value.options : []
  // 组标题：执行器名取 startOptions，额度取工作台已探测的执行器状态（BUG-20261017004）。
  const probed = useSyncExternalStore(store.subscribe, store.getState).executors
  const executors = options.status === 'ready' ? options.value.executors.map(e => probed.find(x => x.executorId === e.executorId) ?? e) : probed
  const rememberKey = rememberKeyOf(context.kind, comboScope)
  const comboRef = picked ?? defaultComboOf(list, readRemembered(storage(), rememberKey))
  const done = (result: NewEntryResult): void => { writeDraft(storage(), context, '', draftScope); defaultAttachmentDrafts.clear(context, draftScope); setAttachments([]); onDone(result) }

  const sendBlockedByLegacyOrScope = legacyDraft !== undefined || nav.scopeInvalidNotice !== undefined || project.blocker !== undefined

  /** F056-CODE-008：失效/归档/无法核实项目的草稿显式迁移到目标归属（如「不归属项目」或另一有效项目）。 */
  const [conflict, setConflict] = useState<string>()
  const migrateInvalidProjectDraft = (confirmed?: string): void => {
    const result = migrateProjectDraft(storage(), defaultAttachmentDrafts, context, draftScope, draftTargetScopeOf(nav.scope, undefined), goal, confirmed)
    setConflict(result.status === 'conflict' ? result.snapshot : undefined)
    if (result.status === 'failed') { setError('无法核实迁移结果，原草稿已保留。请检查本地存储后重试。'); return }
    if (result.status === 'migrated') { setError(undefined); project.chip.onSelect(NO_PROJECT_ITEM) }
  }

  const run = async (): Promise<void> => {
    if (sendBlockedByLegacyOrScope) return
    const reason = blockerOf(context, { goal, comboRef }) ?? project.blocker
    if (reason !== undefined) { setError(reason); return }
    const key = keyRing.current.keyFor({ goal, tier: choice.keyTier, behavior, comboRef, extra: `${attachments.map(a => `${a.name}:${String(a.bytes)}`).join(',')}|project:${projectId ?? ''}` })
    const body = bodyWithAttachments(goal.trim(), attachments)
    setBusy(true); setError(undefined)
    try {
      if (context.kind === 'task') {
        const out = await store.startTask({ ...taskStartTextOf(goal, attachments), comboRef: comboRef as string, behavior: behaviorForContext(context, behavior) === 'discuss' ? 'discuss' : 'implement', idempotencyKey: key, ...(choice.send === undefined ? {} : { approvalTier: choice.send }), ...(projectId === undefined ? {} : { projectId }) })
        const tasks = store.getState().taskList
        const outcome = taskStartOutcomeOf(out, tasks.status === 'ready' ? tasks.value : [])
        if (outcome.kind === 'stay') { setError(outcome.error); return }
        if (outcome.kind === 'switch') { done({ roomId: outcome.roomId, taskId: outcome.taskId, notice: outcome.notice }); return }
        writeRemembered(storage(), comboRef as string, rememberKey)
        done({ roomId: outcome.roomId, taskId: outcome.taskId })
        return
      }
      // 独立会话：首条消息经 startRoom 一次建出 Room + 派工，带审批档。
      const out = await api.startRoom({ body, mentions: [{ comboRef: comboRef as string }], mode: behavior, clientMessageId: key, idempotencyKey: key, ...(choice.send === undefined ? {} : { approvalTier: choice.send }), ...(projectId === undefined ? {} : { projectId }) })
      if (isRejection(out)) { setError(out.message); return }
      writeRemembered(storage(), comboRef as string, rememberKey)
      done({ roomId: out.room.room_id })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }

  /** 点快捷起手：填入模板、设行为、**不发送**；已有内容先确认替换。 */
  const applyQuick = (q: QuickStart): void => {
    const first = fillQuickStart(goal, q)
    const applied = 'needsConfirm' in first ? (globalThis.confirm(REPLACE_CONFIRM) ? fillQuickStart(goal, q, true) : undefined) : first
    if (applied === undefined || 'needsConfirm' in applied) return
    editGoal(applied.template); setBehavior(behaviorForContext(context, applied.behavior))
  }
  const onFiles = (files: readonly File[]): void => {
    const capturedGen = fileReadGenRef.current
    const capturedScope = draftScope
    void readFiles(files, 64 * 1024).then(incoming => {
      if (fileReadGenRef.current !== capturedGen || activeScopeRef.current !== capturedScope) return
      setAttachments(prev => {
        const merged = mergeAttachments(prev, incoming)
        defaultAttachmentDrafts.write(context, merged.attachments, capturedScope)
        setAttachNotice(rejectedNoticeOf(merged.rejected))
        return merged.attachments
      })
    })
  }

  const card = (
    <NewEntryCard
      project={project.chip} projectTitle={context.kind === 'room' ? NEW_ENTRY_COPY.roomProjectChipTitle : NEW_ENTRY_COPY.projectChipTitle} kind={context.kind} contextKind={context.kind} placeholder={copy.placeholder} goal={goal} onGoal={text => { editGoal(text); if (error !== undefined) setError(undefined) }}
      attachments={attachments} attachNotice={attachNotice} onFiles={onFiles} onRemoveAttachment={name => { const next = removeAttachment(attachments, name); setAttachments(next); defaultAttachmentDrafts.write(context, next, draftScope); setAttachNotice(undefined) }}
      tierEditable={tierEditableOf(context)} tier={choice.shown} pickerTier={pickerTierOf(context, choice.shown, undefined)} onTier={setTier} behavior={behavior} behaviors={behaviorOptionsOf(context)} onBehavior={setBehavior}
      options={list} executors={executors} combosLoaded={options.status !== 'loading'} comboOptionsState={options.status} {...(options.status === 'error' ? { comboError: options.message } : {})}
      comboRef={comboRef} onCombo={ref => { setPicked(ref); writeRemembered(storage(), ref, rememberKey) }}
      busy={busy} sendDisabled={sendBlockedByLegacyOrScope} onSend={() => { void run() }} onQuick={applyQuick} error={error ?? (project.blocker !== PROJECT_CHOICE_COPY.loadingBlocker ? project.blocker : undefined)}
    />
  )
  // BUG-20261031003：照 dsh 新会话页（HeroShell）——标题 + 输入卡片 + 快捷起手整组在主区上下居中，再上提一点让输入卡片落在中线附近；
  // 放不下时（长文撑高）整组可滚动、顶部不被裁掉（margin: auto 而不是 justify-content: center）。菜单都走 portal，不会被滚动容器裁剪。
  return (
    <div data-new-entry={context.kind === 'task' ? 'task' : 'solo'} data-new-entry-stage="" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', padding: '0 16px' }}>
      <div style={{ margin: 'auto 0', alignSelf: 'center', width: `min(${String(HERO_MAX_WIDTH)}px, 100%)`, display: 'flex', flexDirection: 'column', padding: `24px 0 ${String(NEW_ENTRY_LIFT_PX)}px` }}>
        {legacyDraft !== undefined && (
          <div role="alert" data-legacy-draft-prompt="" style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-state-warning-bg)', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span>{legacyNotice ?? '发现未确认归属的历史草稿，确认归入当前目标后可继续发送。'}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                {!legacyConflict ? (
                  <button
                    type="button"
                    data-legacy-draft-confirm=""
                    onClick={() => { handleLegacyMigrate('fill') }}
                    style={{ border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer1)', color: 'inherit', padding: '4px 10px', cursor: 'pointer', font: 'inherit' }}
                  >
                    确认归属并迁入
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      data-legacy-draft-overwrite=""
                      onClick={() => { handleLegacyMigrate('overwrite') }}
                      style={{ border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer1)', color: 'inherit', padding: '4px 10px', cursor: 'pointer', font: 'inherit' }}
                    >
                      覆盖当前草稿
                    </button>
                    <button
                      type="button"
                      data-legacy-draft-discard=""
                      onClick={() => { handleLegacyMigrate('discard') }}
                      style={{ border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer1)', color: 'inherit', padding: '4px 10px', cursor: 'pointer', font: 'inherit' }}
                    >
                      保留当前、放弃旧稿
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
        {project.blocker !== undefined && project.blocker !== PROJECT_CHOICE_COPY.loadingBlocker && project.wantedId !== undefined && (goal.length > 0 || attachments.length > 0) && (
          <div role="alert" data-invalid-project-draft-prompt="" style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-state-warning-bg)', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span>{project.blocker}</span>
            <Modal open={conflict !== undefined} onClose={() => setConflict(undefined)} title="覆盖未归属项目的草稿？" closeLabel="取消覆盖"
              footer={<>
                <Button variant="outline" onClick={() => setConflict(undefined)}>取消</Button>
                <Button data-migrate-overwrite="" style={{ color: 'var(--dsw-alias-state-error-primary)' }} onClick={() => migrateInvalidProjectDraft(conflict)}>覆盖并迁入</Button>
              </>}>
              迁入后，未归属项目中已有的正文和附件将被替换，无法撤销。
            </Modal>
            <button
              type="button"
              data-migrate-draft-unowned=""
              onClick={() => { migrateInvalidProjectDraft(undefined) }}
              style={{ border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6, background: 'var(--dsw-alias-bg-layer1)', color: 'inherit', padding: '4px 10px', cursor: 'pointer', font: 'inherit' }}
            >
              迁入不归属项目
            </button>
          </div>
        )}
        <HeroHeadline title={copy.title} subtitle={copy.subtitle} />
        {card}
      </div>
    </div>
  )
}
