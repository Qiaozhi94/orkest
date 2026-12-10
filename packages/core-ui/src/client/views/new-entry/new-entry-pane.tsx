/**
 * F038 T017 / T018（`FR-007` / `UX-003` / `AC-007`；design §2 / §6）—— 居中新建页（任务 / 独立会话两种上下文；任务内会话见 `task-room-new-pane.tsx`）：
 * 照 dsh 新会话页整组上下居中（BUG-20261031003；不再用 `RoomStage` 的上下两半）+ `HeroHeadline` + 输入框卡片（`new-entry-card.tsx`）。
 * 任务：发送 = `startTask`（建任务 + 首派）、「仅创建」= `createTask`（只建任务）；独立会话：发送 = `startRoom`（带 `approvalTier`）。
 * 发送前零写入（附件只在浏览器里读）。F013：初始审批档经 `coreFacts()` 取 Core 的默认档，读回之前且没动过时显示「默认」、发送不带档。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-pane
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { ApprovalTier, StartOptions } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi, ProjectsApi } from '../../data/api.ts'
import { isRejection } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import { HERO_MAX_WIDTH } from '../../room-hero-model.ts'
import { HeroHeadline } from '../room-hero.tsx'
import { defaultComboOf, readRemembered, writeRemembered } from '../task/new-task-model.ts'
import { NewEntryCard } from './new-entry-card.tsx'
import { bodyWithAttachments, mergeAttachments, onlyCreateDisabledReason, rejectedNoticeOf, removeAttachment, taskStartTextOf } from './attachments.ts'
import type { Attachment } from './attachments.ts'
import { readDraft, writeDraft } from './new-entry-draft.ts'
import { NEW_ENTRY_COPY, actionsOf, behaviorForContext, behaviorOptionsOf, blockerOf, createKeyRing, newEntryCopy, pickerTierOf, taskStartOutcomeOf, tierChoiceOf, tierEditableOf } from './new-entry-model.ts'
import type { DefaultTierState, NewEntryAction, NewEntryBehavior } from './new-entry-model.ts'
import { useProjectChoice } from './project-choice.ts'
import { PROJECT_CHOICE_KEY, ROOM_PROJECT_CHOICE_KEY } from './project-choice-model.ts'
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

/** F013（DOC-010）：打开新建页即读一次 Core 的默认审批档；读失败按「读回之前」处理。 */
function useDefaultTier(api: CoreApi): DefaultTierState {
  const [state, setState] = useState<DefaultTierState>({ status: 'loading' })
  useEffect(() => {
    let live = true
    api.coreFacts().then(f => { if (live) setState({ status: 'ready', tier: f.defaultApprovalTier }) }, () => { if (live) setState({ status: 'error' }) })
    return () => { live = false }
  }, [api])
  return state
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
  const [goal, setGoal] = useState(() => readDraft(storage(), context))
  const [pickedTier, setTier] = useState<ApprovalTier | undefined>()
  const facts = useDefaultTier(api)
  const choice = tierChoiceOf(pickedTier, facts)
  const [behavior, setBehavior] = useState<NewEntryBehavior>(context.kind === 'task' ? 'implement' : 'discuss')
  const [picked, setPicked] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [attachments, setAttachments] = useState<readonly Attachment[]>([])
  const [attachNotice, setAttachNotice] = useState<string | undefined>()
  // F053：独立会话页同样选项目（缺省值另记一个键）；读取中同样挡住发送（F053-DOC-001：建好后改不了项目）。
  const project = useProjectChoice(projects, storage, context.kind === 'room' ? ROOM_PROJECT_CHOICE_KEY : PROJECT_CHOICE_KEY)
  const projectId = project.selectedId
  // F038-CODE-008：幂等键按「动作 + 目标 + 档位 + 行为 + 组合」派生，输入变更即换键（见 new-entry-model 的 createKeyRing）。
  const keyRing = useRef(createKeyRing(randomId))
  const options = useOptions(store)
  useEffect(() => { writeDraft(storage(), context, goal) }, [context, goal])
  const list = options.status === 'ready' ? options.value.options : []
  // 组标题：执行器名取 startOptions，额度取工作台已探测的执行器状态（BUG-20261017004）。
  const probed = useSyncExternalStore(store.subscribe, store.getState).executors
  const executors = options.status === 'ready' ? options.value.executors.map(e => probed.find(x => x.executorId === e.executorId) ?? e) : probed
  const comboRef = picked ?? defaultComboOf(list, readRemembered(storage()))
  const done = (result: NewEntryResult): void => { writeDraft(storage(), context, ''); onDone(result) }

  const run = async (action: NewEntryAction): Promise<void> => {
    const reason = blockerOf(context, { goal, comboRef, action }) ?? project.blocker
    if (reason !== undefined) { setError(reason); return }
    const createBlocked = action === 'create' ? onlyCreateDisabledReason(attachments) : undefined
    if (createBlocked !== undefined) { setError(createBlocked); return }
    const key = keyRing.current.keyFor(action, { goal, tier: choice.keyTier, behavior, comboRef, extra: `${attachments.map(a => `${a.name}:${String(a.bytes)}`).join(',')}|project:${projectId ?? ''}` })
    const body = bodyWithAttachments(goal.trim(), attachments)
    setBusy(true); setError(undefined)
    try {
      if (action === 'create') {
        const { task, room } = await api.createTask(goal.trim(), key, choice.send, projectId)
        done({ roomId: room.room_id, taskId: task.task_id })
        return
      }
      if (context.kind === 'task') {
        const out = await store.startTask({ ...taskStartTextOf(goal, attachments), comboRef: comboRef as string, behavior: behaviorForContext(context, behavior) === 'discuss' ? 'discuss' : 'implement', idempotencyKey: key, ...(choice.send === undefined ? {} : { approvalTier: choice.send }), ...(projectId === undefined ? {} : { projectId }) })
        const tasks = store.getState().taskList
        const outcome = taskStartOutcomeOf(out, tasks.status === 'ready' ? tasks.value : [])
        if (outcome.kind === 'stay') { setError(outcome.error); return }
        if (outcome.kind === 'switch') { done({ roomId: outcome.roomId, taskId: outcome.taskId, notice: outcome.notice }); return }
        writeRemembered(storage(), comboRef as string)
        done({ roomId: outcome.roomId, taskId: outcome.taskId })
        return
      }
      // 独立会话：首条消息经 startRoom 一次建出 Room + 派工，带审批档。
      const out = await api.startRoom({ body, mentions: [{ comboRef: comboRef as string }], mode: behavior, clientMessageId: key, idempotencyKey: key, ...(choice.send === undefined ? {} : { approvalTier: choice.send }), ...(projectId === undefined ? {} : { projectId }) })
      if (isRejection(out)) { setError(out.message); return }
      writeRemembered(storage(), comboRef as string)
      done({ roomId: out.room.room_id })
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }

  /** 点快捷起手：填入模板、设行为、**不发送**；已有内容先确认替换。 */
  const applyQuick = (q: QuickStart): void => {
    const first = fillQuickStart(goal, q)
    const applied = 'needsConfirm' in first ? (globalThis.confirm(REPLACE_CONFIRM) ? fillQuickStart(goal, q, true) : undefined) : first
    if (applied === undefined || 'needsConfirm' in applied) return
    setGoal(applied.template); setBehavior(behaviorForContext(context, applied.behavior))
  }
  const onFiles = (files: readonly File[]): void => {
    void readFiles(files, 64 * 1024).then(incoming => {
      const merged = mergeAttachments(attachments, incoming)
      setAttachments(merged.attachments); setAttachNotice(rejectedNoticeOf(merged.rejected))
    })
  }

  const card = (
    <NewEntryCard
      project={project.chip} projectTitle={context.kind === 'room' ? NEW_ENTRY_COPY.roomProjectChipTitle : NEW_ENTRY_COPY.projectChipTitle} kind={context.kind} contextKind={context.kind} placeholder={copy.placeholder} goal={goal} onGoal={text => { setGoal(text); if (error !== undefined) setError(undefined) }}
      attachments={attachments} attachNotice={attachNotice} onFiles={onFiles} onRemoveAttachment={name => { setAttachments(removeAttachment(attachments, name)); setAttachNotice(undefined) }}
      tierEditable={tierEditableOf(context)} tier={choice.shown} pickerTier={pickerTierOf(context, choice.shown, undefined)} onTier={setTier} behavior={behavior} behaviors={behaviorOptionsOf(context)} onBehavior={setBehavior}
      options={list} executors={executors} combosLoaded={options.status !== 'loading'} comboOptionsState={options.status} {...(options.status === 'error' ? { comboError: options.message } : {})}
      createDisabledReason={onlyCreateDisabledReason(attachments)} comboRef={comboRef} onCombo={setPicked}
      effortRefresh={async (executorId, model) => { const result = await store.refreshModelEfforts(executorId, model); if (result.status === 'done') options.reload(); return result }} actions={actionsOf(context)} busy={busy} onRun={a => { void run(a) }} onQuick={applyQuick} error={error}
    />
  )
  // BUG-20261031003：照 dsh 新会话页（HeroShell）——标题 + 输入卡片 + 快捷起手整组在主区上下居中，再上提一点让输入卡片落在中线附近；
  // 放不下时（长文撑高）整组可滚动、顶部不被裁掉（margin: auto 而不是 justify-content: center）。菜单都走 portal，不会被滚动容器裁剪。
  return (
    <div data-new-entry-stage="" style={{ flex: '1 1 0', minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', padding: '0 16px' }}>
      <div style={{ margin: 'auto 0', alignSelf: 'center', width: `min(${String(HERO_MAX_WIDTH)}px, 100%)`, display: 'flex', flexDirection: 'column', padding: `24px 0 ${String(NEW_ENTRY_LIFT_PX)}px` }}>
        <HeroHeadline title={copy.title} subtitle={copy.subtitle} />
        {card}
      </div>
    </div>
  )
}
