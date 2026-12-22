/**
 * 唯一输入框（T025 / T040 / F056）：@ 选择、发送/停止键、派工模式与上下文预览、固定来源闸门与按 Room 共享草稿。
 * @module @qiaozhi/orkest-core-ui/client/views/composer
 */
import { DraftQuote, useReplyDraft } from './message-links.tsx'
import { RoomCompose } from './task/room-view.tsx'
import { useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ComboOption, ContextPreview, ExecutorStatus, PasteMark, RoomView } from '@qiaozhi/orkest-core-service/types'
import { isRejection, type CoreApi } from '../data/api.ts'
import type { Loadable, WorkbenchStore } from '../data/store.ts'
import { quotaOf, withComboObserved } from '../copy.ts'
import { instancePickOf } from '../instance-pick.ts'
import { InstancePickRow } from './instance-pick-row.tsx'
import { FindingBriefBar } from './finding-brief-bar.tsx'
import { currentPreviewOf, defaultModeOf, draftFor, draftPrecheckOf, isFreshMode, normalizePasted, pasteMarksOf, subjectPathsOf, verifySubjectOf } from '../dispatch-model.ts'
import type { Draft, WorkMode } from '../dispatch-model.ts'
import { expectFirstPaint } from '../metrics.ts'
import { ACCEPT_SEND, draftOf, liveLinkOf, pendingRecommendationsOf, recommendationIdForSend } from '../draft-model.ts'
import type { Draft as RecommendationDraft } from '../draft-model.ts'
import { isRunning, isSendEnter, sendKeyOf } from '../send-key-model.ts'
import type { InflightItem } from '../send-key-model.ts'
import { useExistingCombo } from './use-existing-combo.ts'
import { currentRecipientsOf, isLeadCandidate, roomLeadOf, targetsOf } from '../targets.ts'
import type { FollowedRecipients, Target } from '../targets.ts'
import { DispatchPanel } from './dispatch-panel.tsx'
import { RoomProcess } from './task/room-style.tsx'
import { RoomLeadMenu, RoomRecipients, RoomToolbar, ModeControl } from './task/room-toolbar.tsx'
import { SendKey } from './send-key.tsx'
import { useAutoHeight } from './composer-autosize.ts'
import { useElapsed, waitingCopy } from './use-elapsed.ts'
import { composerFrameCss, T } from './styles.ts'
import { Quota } from './composer-quota.tsx'
import { briefDroppedOf, linkExtrasOf, previewBriefOf, previewDispatchKeyOf, sendBlockOf } from './composer-model.ts'
import { ComposerWarnings } from './composer-warnings.tsx'
import { MentionPicker } from './combo-picker/mention-picker.tsx'
import { randomId } from '../random-id.ts'
import { ComposerAdvice } from './composer-advice.tsx'
import type { ActionRunner } from './task/action-model.ts'
import { useComposerScope } from './composer-scope.ts'
import { BoundBriefBanner, checkFindingsStillOpen, useRoomBoundBrief } from './composer-invalid-source.tsx'
import { checkBoundBriefBeforeSend, effectiveBoundBriefForSend, matchBoundBriefRecommendation, removeBoundBriefEffect, steerExecutionBlockOf } from '../composer-brief-guard.ts'
import { bumpRoomDraftRevision, completeRoomDraftSend, markRoomBriefInvalid, missingPickedTargetReasonOf, patchRoomDraftState, readRoomDraftState, resolvePickedTargets, setRoomBrief } from './room-draft-store.ts'

export function Composer({ roomId, view, combos, executors, executorsLoaded, store, api, inflight, runner, draftRequest, hero = false, leadingTools, seed, onDraftChange }: {
  roomId: string; view: RoomView; combos: readonly ComboOption[]; executors: readonly ExecutorStatus[]; executorsLoaded: boolean; store: WorkbenchStore
  api: CoreApi | undefined; inflight: readonly InflightItem[]; runner?: ActionRunner | undefined
  draftRequest?: { readonly dispatchId: string; readonly nonce: number }; hero?: boolean; leadingTools?: ReactNode
  seed?: { readonly nonce: number; readonly body: string; readonly mode?: WorkMode }; onDraftChange?: (body: string) => void
}) {
  const taskRoom = useContext(RoomProcess) !== undefined && !hero
  const replyTo = useReplyDraft(roomId)
  const initialDraft = useRef(readRoomDraftState(roomId)).current
  const initialSeedNonce = useRef(seed?.nonce).current
  const [body, setBody] = useState(() => seed?.body ?? initialDraft.body)
  const targets = targetsOf(view, combos)
  const [selection, setPicked] = useState<readonly Target[] | undefined>(() => resolvePickedTargets(initialDraft.pickedKeys, targets))
  const boundBrief = useRoomBoundBrief(roomId, view.room?.task_id)
  const [following, setFollowing] = useState<FollowedRecipients>()
  const [missingTargetNotice, setMissingTargetNotice] = useState<string | undefined>(() => missingPickedTargetReasonOf(initialDraft.pickedKeys, targets))
  const [notice, setNotice] = useState<{ code: string; text: string; rule?: string } | undefined>(() => (missingTargetNotice === undefined ? undefined : { code: 'target_missing', text: missingTargetNotice }))
  const [sending, setSending] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(inputRef, body, taskRoom)
  const sendingRef = useRef(false)
  const markEdited = (): void => { bumpRoomDraftRevision(roomId) }
  const draftId = useRef<Draft | undefined>(initialDraft.draft)
  const [steerExecId, setSteerExecId] = useState<string | undefined>(() => initialDraft.steerExecId)
  const picked = selection ?? currentRecipientsOf(following, view, targets)
  const lead = roomLeadOf(view, targets)
  const { preferred, remember } = useExistingCombo(api, view, targets, combos, executors)
  const fallback = missingTargetNotice ? undefined : preferred ?? lead
  const recipients = picked.length > 0 ? picked : fallback ? [fallback] : []
  const [panelOpen, setPanelOpen] = useState(false)
  const [modeMenu, setModeMenu] = useState(false)
  const [chosenMode, setChosenMode] = useState(() => seed === undefined ? initialDraft.chosenMode : seed.mode)
  const [draftMode, setDraftMode] = useState<WorkMode | undefined>(() => initialDraft.draftMode)
  const [linked, setLinked] = useState<string | undefined>(() => initialDraft.linked)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [settingLead, setSettingLead] = useState(false)
  const now = Date.now()
  const draft = linked === undefined ? undefined : draftOf(view, now, linked)
  const pendingIds = pendingRecommendationsOf(view, now).map(d => d.dispatch_id)
  const latestBriefRec = matchBoundBriefRecommendation(view.dispatches, boundBrief.brief)
  useEffect(() => {
    if (latestBriefRec === undefined || missingTargetNotice !== undefined) return
    const d = draftOf(view, Date.now(), latestBriefRec.dispatch_id)
    if (d === undefined) return
    if (picked.length === 0) { setPicked([d.target]); setDraftMode(d.mode); setLinked(d.recommendationId); setMissingTargetNotice(undefined); return }
    if (linked === undefined && picked.length === 1 && picked[0]?.key === d.target.key) { setLinked(d.recommendationId); if (draftMode === undefined) setDraftMode(d.mode) }
  }, [latestBriefRec?.dispatch_id, picked.length, missingTargetNotice]) // eslint-disable-line react-hooks/exhaustive-deps -- 绑定发现摘要到达推荐时自动就位收件人并恢复推荐模式
  const recommendationId = recommendationIdForSend(linked, picked.length, pendingIds)
  const [rawPreview, setPreview] = useState<Loadable<ContextPreview> | undefined>()
  const [previewFor, setPreviewFor] = useState<string | undefined>()
  const [pastes, setPastes] = useState<readonly { start: number; text: string }[]>([])
  const [serverDefault, setServerDefault] = useState<WorkMode | undefined>()
  const defaultMode = serverDefault ?? defaultModeOf(view)
  const normalMode = chosenMode ?? (view.room === null ? 'discuss' : undefined)
  const sendMode = recommendationId === undefined ? normalMode : draftMode
  const mode = sendMode ?? defaultMode
  const first = recipients[0]
  const effectiveMode: WorkMode = recommendationId === undefined && sendMode === undefined && first?.role === 'reviewer' ? 'verify' : mode
  const { scope: { override, subject, pathsText, instance, briefDroppedFor }, clear: clearScope, update: editScope } =
    useComposerScope(JSON.stringify([recipients.map(t => t.key), effectiveMode, recommendationId]), markEdited, { instance: initialDraft.instance, briefDroppedFor: initialDraft.briefDroppedFor })
  useEffect(() => { patchRoomDraftState(roomId, { body, pickedKeys: missingTargetNotice ? initialDraft.pickedKeys : selection?.map(t => t.key), chosenMode, draftMode, linked, instance, briefDroppedFor, steerExecId }, false) }, [roomId, body, selection, chosenMode, draftMode, linked, instance, briefDroppedFor, steerExecId, missingTargetNotice, initialDraft])
  const subjectPaths = effectiveMode === 'verify' ? subjectPathsOf(pathsText) : []
  /** 仍留在正文里的粘贴片段：按片段重新定位（之后在前面补字也不丢），被改掉的不再算粘贴（F004-CODE-005）。 */
  const liveMarks = pasteMarksOf(body, pastes)
  // F038：本机草稿用于初始化，后续 nonce 对应快捷起手等显式填入。
  useEffect(() => {
    if (seed === undefined || initialSeedNonce === seed.nonce) return
    markEdited(); setBody(seed.body); setChosenMode(seed.mode); setNotice(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应新的填入请求（nonce）
  }, [seed?.nonce])
  useEffect(() => { onDraftChange?.(body) }, [body])  // eslint-disable-line react-hooks/exhaustive-deps -- 只在正文变化时回报
  const resetDispatch = (): void => { clearScope(); setDraftMode(undefined); setPastes([]); setPanelOpen(false); setModeMenu(false) }
  const chooseMode = (m: WorkMode): void => {
    markEdited()
    if (recommendationId === undefined) setChosenMode(m)
    else setDraftMode(m)
    clearScope(); setModeMenu(false)
    if (m === 'verify') setPanelOpen(true)
  }

  // F033 T043：推荐即草稿。草稿不另存、由 proposed 推荐现算；关联只在「恰好 @ 一位成员」时随发送带上。
  /** 填入时的草稿原样（推荐被拒 / 过期 / 已确认后，用户没动过的草稿随之撤掉，不留残文）。 */
  const filled = useRef<{ body: string; target: string } | undefined>(undefined)
  const handledDraft = useRef(draftRequest?.nonce)
  const applyDraft = (d: RecommendationDraft): void => {
    if (sendingRef.current) return
    if (body.trim() !== '' && !untouched() && !globalThis.confirm('用派工建议替换当前输入？')) return
    markEdited(); resetDispatch()
    setBody(d.body); setPicked([d.target]); setSteerExecId(undefined); setMissingTargetNotice(undefined); setDraftMode(d.mode); setLinked(d.recommendationId); setNotice(undefined)
    filled.current = { body: d.body, target: d.target.key }
    draftId.current = undefined
    inputRef.current?.focus()
  }
  const untouched = (): boolean => {
    const f = filled.current
    return f !== undefined && body === f.body && picked.length === 1 && picked[0]?.key === f.target
  }
  useEffect(() => {
    if (draftRequest === undefined || draftRequest.nonce === handledDraft.current) return
    handledDraft.current = draftRequest.nonce
    const d = draftOf(view, Date.now(), draftRequest.dispatchId)
    if (d !== undefined) applyDraft(d)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应新的「放进输入框」点击
  }, [draftRequest?.nonce])
  // F033-CODE-010：关联的推荐已不再待确认（被拒 / 过期 / 已确认，草稿多半已换成另一条）→ 清掉关联，之后按普通消息发出。
  // 用函数式更新：同一轮里草稿 effect 可能刚把关联换成新推荐，不能被这里按旧 id 清掉。
  const linkedLive = liveLinkOf(linked, pendingIds)
  useEffect(() => {
    if (linked === undefined || linkedLive !== undefined) return
    if (untouched()) { setBody(''); setPicked(undefined) }
    filled.current = undefined
    setLinked(cur => cur === linked ? undefined : cur)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在关联失效时撤掉未编辑的草稿
  }, [linked, linkedLive])
  const instancePick = recommendationId === undefined ? instancePickOf(view, effectiveMode, recipients) : { required: false as const }
  const pickedInstance = instancePick.required && instancePick.options.some(o => o.id === instance) ? instance : undefined
  const previewBrief = previewBriefOf(recommendationId, briefDroppedFor)
  const previewExtras = linkExtrasOf({ pickedInstance, recommendationId, briefDroppedFor })
  const previewKey = JSON.stringify([roomId, first?.key, effectiveMode, override, subject, subjectPaths, recommendationId, pickedInstance, previewBrief, previewDispatchKeyOf(view.dispatches)])
  const previewIdentity = JSON.stringify([roomId, first?.key, effectiveMode, subject, subjectPaths, recommendationId, pickedInstance])
  const wantPreview = first !== undefined && (panelOpen || effectiveMode === 'verify')
  useEffect(() => {
    if (first === undefined || !wantPreview) { setPreview(undefined); setPreviewFor(undefined); return undefined }
    let live = true
    const requested = previewIdentity
    store.previewContext({
      roomId, target: first.mention, mode: effectiveMode, override, ...(effectiveMode === 'verify' && subject !== undefined ? { subjectDispatchId: subject } : {}),
      ...(subjectPaths.length > 0 ? { subjectPaths } : {}),
      ...(recommendationId === undefined ? {} : { recommendationId }),
      ...previewExtras,
      ...previewBrief,
    })
      .then(r => { if (live) { setPreview(isRejection(r) ? { status: 'error', message: r.message } : { status: 'ready', value: r }); setPreviewFor(requested) } },
        (e: unknown) => { if (live) { setPreview({ status: 'error', message: e instanceof Error ? e.message : String(e) }); setPreviewFor(requested) } })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- previewKey 覆盖了全部输入
  }, [previewKey, wantPreview])
  const preview = currentPreviewOf(rawPreview, previewFor, previewIdentity)
  useEffect(() => { if (rawPreview?.status === 'ready') setServerDefault(rawPreview.value.defaultMode) }, [rawPreview])
  useEffect(() => { setServerDefault(undefined) }, [roomId, view.dispatches.length])
  const pasteMarks = (): PasteMark[] => liveMarks
  // BUG-20260929002：按推荐发送没有弹窗可看——预览按推荐的检视对象装配，缺必需来源就在草稿旁写明缺什么、怎么补，发送时不放行。
  const draftMissing = recommendationId !== undefined ? draftPrecheckOf(mode, preview?.status === 'ready' ? preview.value : undefined) : []
  const linkedDraft = recommendationId === undefined || draft?.recommendationId !== recommendationId ? undefined : draft
  const elapsed = useElapsed(sending && recommendationId !== undefined)

  const chooseRecipient = (t?: Target): void => {
    markEdited()
    // 收件人和模型组合共用单选。换人时，原成员的推荐不能随正文转发。
    if (!t || t.key !== picked[0]?.key) { setLinked(undefined); filled.current = undefined }
    if (t?.comboRef !== undefined && ('comboRef' in t.mention || isLeadCandidate(t))) remember(t.comboRef)
    // 明确选中正在运行的常规成员时绑定本次执行（F062：专职检视成员禁止 steer，不绑定 steerExecId）。
    const id = t && 'participantId' in t.mention ? t.mention.participantId : undefined
    const active = id && t?.role !== 'reviewer' ? inflight.find(item => item.dispatch.target_participant_id === id && isRunning(item)) : undefined
    setSteerExecId(active ? active.execution?.execution_id : undefined)
    setMissingTargetNotice(undefined)
    setPicked(t ? [t] : [])
    setNotice(undefined)
    void store.refreshExecutors()
  }

  const send = (): void => {
    if (body.trim().length === 0) return
    if (boundBrief.isInvalid) { setNotice({ code: 'invalid_source', text: boundBrief.brief?.invalidReason ?? '绑定的发现已失效，请移除后再发送' }); return }
    if (missingTargetNotice !== undefined) { setNotice({ code: 'target_missing', text: missingTargetNotice }); return }
    const steerBlock = steerExecutionBlockOf(steerExecId, view.executions)
    if (steerBlock !== undefined) { setNotice({ code: 'steer_target_ended', text: steerBlock }); return }
    if (!first) { setNotice({ code: 'no_mention', text: '此会话还没有可续聊的主理人，请先 @ 一位成员' }); return }
    if (sendingRef.current) return
    // 被验证对象总是显式传入弹窗里显示的那一条（默认值也传），窗口内新结算的实现不会顶替它（DOC-023）；
    const verifying = recommendationId !== undefined ? { ready: effectiveMode !== 'verify' || preview !== undefined, subject: undefined } : verifySubjectOf(effectiveMode, subject, preview?.status === 'ready' ? preview.value : undefined)
    const block = sendBlockOf({ draftMissing, instanceRequired: instancePick.required, instanceDivergent: instancePick.required && instancePick.divergent === true, pickedInstance, verifyReady: verifying.ready })
    if (block !== undefined) { setNotice(block); return }
    const shownSubject = verifying.subject
    const marks = pasteMarks()
    sendingRef.current = true
    const submittedRevision = readRoomDraftState(roomId).revision
    const draftExtras = linkExtrasOf({ pickedInstance, recommendationId, briefDroppedFor })
    const draft = draftFor(draftId.current, { roomId, body, targets: [first.key], mode: sendMode, override, chosenSubject: subject, marks, paths: subjectPaths, recommendationId, replyTo, ...draftExtras }, shownSubject, randomId)
    draftId.current = draft
    patchRoomDraftState(roomId, { draft }, false)
    const clientMessageId = draft.id
    const clickedAt = performance.now()
    setSending(true)
    setNotice(undefined)
    const extra = {
      ...(sendMode === undefined ? {} : { mode: sendMode }),
      ...(override.removed.length > 0 || override.expanded ? { override } : {}),
      ...(effectiveMode === 'verify' && draft.subject !== undefined ? { subjectDispatchId: draft.subject } : {}),
      ...(subjectPaths.length > 0 ? { subjectPaths } : {}),
      ...(marks.length > 0 ? { pasteMarks: marks } : {}),
      ...linkExtrasOf({ pickedInstance, recommendationId, briefDroppedFor }),
    }
    const briefToVerify = effectiveBoundBriefForSend({ boundBrief: boundBrief.brief, taskId: view.room?.task_id, recommendationId, briefDropped: briefDroppedOf(briefDroppedFor, recommendationId), dispatches: view.dispatches })
    void checkBoundBriefBeforeSend(briefToVerify, checkFindingsStillOpen, r => { markRoomBriefInvalid(roomId, r) }).then(gate => {
      if (!gate.allowed) { setNotice({ code: 'invalid_source', text: gate.reason ?? '绑定的发现已失效' }); sendingRef.current = false; setSending(false); return }
      if (briefToVerify && !recommendationId) { setNotice({ code: 'invalid_source', text: '固定来源已变化，请重新选择推荐' }); sendingRef.current = false; setSending(false); return }
      store.send({ roomId, clientMessageId, body, ...(replyTo && { replyTo }), ...(gate.findingVersions && { findingVersions: gate.findingVersions }), mentions: [first.mention], ...extra, ...(recommendationId === undefined ? {} : { recommendationId }) }, ids => { expectFirstPaint(ids, clickedAt) })
        .then(result => {
          if (result.ok) {
            if (recommendationId === undefined) setHidden(prev => new Set([...prev, ...pendingIds]))
            draftId.current = undefined
            if (!completeRoomDraftSend(roomId, submittedRevision)) return
            if (recommendationId === undefined) {
              const id = result.message.mentions[0]
              const target = id === undefined ? first : { ...first, key: `p:${id}`, mention: { participantId: id } }
              const followsRecipient = effectiveMode !== 'verify' && !isFreshMode(effectiveMode, view)
              setFollowing(followsRecipient ? { messageId: result.message.message_id, targets: [target] } : undefined)
            }
            filled.current = undefined; setBody(''); setRoomBrief(roomId, undefined)
            setPicked(undefined); setSteerExecId(undefined); setLinked(undefined); setChosenMode(undefined); resetDispatch(); return
          }
          if (readRoomDraftState(roomId).revision === submittedRevision) setNotice({ code: result.code, text: result.message, ...('rule' in result && typeof result.rule === 'string' ? { rule: result.rule } : {}) })
        }, (e: unknown) => { if (readRoomDraftState(roomId).revision === submittedRevision) setNotice({ code: 'transport', text: e instanceof Error ? e.message : String(e) }) })
        .finally(() => { sendingRef.current = false; setSending(false) })
    })
  }

  const members = targets.filter(t => t.key.startsWith('p:') && t.disabledReason === undefined)
  const changeLead = (participantId: string): void => {
    if (api === undefined) return
    setSettingLead(true)
    setNotice(undefined)
    void api.setRoomLead(roomId, participantId).then(result => {
      if (isRejection(result)) setNotice({ code: result.code, text: result.message })
    }, (error: unknown) => { setNotice({ code: 'transport', text: error instanceof Error ? error.message : String(error) }) }).finally(() => { setSettingLead(false) })
  }
  const quotaExecutor = recipients.length === 1 ? withComboObserved(executors.find(e => e.executorId === first?.executorId), combos.find(c => c.comboRef === first?.comboRef)) : undefined
  const prompt = missingTargetNotice ?? (picked.length > 0 ? '写下你的消息' : preferred && preferred.key !== lead?.key ? `发送给 ${preferred.label}，或 @ 其他成员` : lead === undefined ? '@ 一位成员，写下你的消息' : `发送给主理人 ${lead.label}，或 @ 其他成员`)
  const quota = quotaOf(quotaExecutor)
  const combo = combos.find(c => c.comboRef === first?.comboRef)?.comboLabel ?? first?.label ?? '选择模型组合'
  const caption = (steerExecId ? '本次追加 · ' : '') + combo
  return (
    <section className={taskRoom ? 'dock' : undefined} aria-label="输入框" data-composer="" data-composer-fixed="" data-composer-hero={hero ? '' : undefined} style={taskRoom ? undefined : { padding: hero ? 0 : '8px clamp(12px, 3vw, 28px) 18px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <BoundBriefBanner roomId={roomId} {...(view.room?.task_id === undefined ? {} : { taskId: view.room.task_id })} onRemove={() => { const eff = removeBoundBriefEffect({ recommendationId, body }); markEdited(); draftId.current = undefined; if (draftMode !== undefined) setChosenMode(draftMode); setLinked(eff.linked); setDraftMode(eff.draftMode); editScope({ briefDroppedFor: eff.briefDroppedFor }) }} />
      <ComposerWarnings view={view} mode={effectiveMode} modeChosen={draft === undefined && chosenMode !== undefined} picked={recipients} onContinue={chooseMode} />
      {panelOpen && (
        <DispatchPanel
          view={view} targetLabel={first?.label} targetComboRef={first?.comboRef} mode={effectiveMode} defaultMode={defaultMode}
          onMode={chooseMode} preview={preview} override={override} onOverride={value => { editScope({ override: value }) }}
          subjectDispatchId={subject} onSubject={value => { editScope({ subject: value }) }} subjectPathsText={pathsText} onSubjectPaths={value => { editScope({ pathsText: value }) }} onClose={() => { setPanelOpen(false) }}
        />
      )}
      <InstancePickRow pick={instancePick} value={pickedInstance} onPick={value => { editScope({ instance: value }) }} />
      <ComposerAdvice view={view} combos={combos} runner={runner} hidden={hidden} linked={linked} onFill={id => { const next = draftOf(view, Date.now(), id); if (next !== undefined) applyDraft(next) }} />
      <style>{composerFrameCss}</style>
      {replyTo && <DraftQuote roomId={roomId} source={replyTo} view={view} state={store.getState()} />}
      <RoomCompose inputRef={inputRef} cardStyle={taskRoom ? undefined : { display: 'flex', flexDirection: 'column', gap: 0, padding: 10 }}
        chips={picked.length > 0 && (
            <div data-mention-chips="" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {picked.map(t => (
                <span key={t.key} data-mention-chip={t.key} style={{ padding: '2px 8px', borderRadius: 10, background: T.tint, fontSize: 12 }}>
                  @{t.label} <button type="button" aria-label={`移除 ${t.label}${t.role === 'reviewer' ? '成员' : ''}`} onClick={() => { chooseRecipient() }} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
                </span>
              ))}
            </div>
          )}
        input={{
          'aria-label': '消息', value: body, placeholder: taskRoom ? '输入指令或追问…' : prompt, 'aria-description': taskRoom ? prompt : undefined,
          onChange: e => { markEdited(); setBody(e.target.value) },
          onPaste: e => {
            const text = normalizePasted(e.clipboardData.getData('text'))
            const start = e.currentTarget.selectionStart
            if (text.length > 0) { markEdited(); setPastes(prev => [...prev, { start, text }]) }
          },
          onKeyDown: e => { if (isSendEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) { e.preventDefault(); send() } },
          style: taskRoom ? undefined : { display: 'block', width: '100%', boxSizing: 'border-box', resize: 'none', font: 'inherit', lineHeight: '22px', padding: '2px 5px 6px', minHeight: 54, border: 'none', background: 'transparent', color: T.label },
        }}>
        <RoomToolbar taskRoom={taskRoom} leading={leadingTools} panelOpen={panelOpen} togglePanel={() => { setPanelOpen(o => !o); setModeMenu(false) }}
          target={<RoomRecipients members={members} recipients={recipients} steer={steerExecId !== undefined} onPick={chooseRecipient} />}
          mode={<ModeControl taskRoom={taskRoom} view={view} first={first} mode={mode} modeMenu={modeMenu} chooseMode={chooseMode}
            toggleMode={() => { setModeMenu(o => !o); setPanelOpen(false) }} closeMode={() => { setModeMenu(false) }} />}
          picker={<MentionPicker caption={taskRoom ? caption : undefined} combos={combos} targets={targets} executors={executors} preferred={!missingTargetNotice && picked.length === 0 ? preferred : undefined} picked={picked} leadId={lead?.key} tier={view.approvalTier}
            onOpen={() => { void store.refreshExecutors() }} onPick={chooseRecipient} />}
          extra={(!taskRoom || panelOpen || (quota.state === 'readable' && quota.exhausted)) && <>
            {recipients.length === 1 && <Quota executor={quotaExecutor} />}
            {lead && api && <RoomLeadMenu members={members.filter(isLeadCandidate)} lead={lead} pending={settingLead} onPick={changeLead} />}
          </>}>
          <SendKey taskRoom={taskRoom}
            model={sendKeyOf({ body, pickedCount: picked.length, pickedParticipantIds: picked.flatMap(t => (t.key.startsWith('p:') ? [t.key.slice(2)] : [])), inflight, executors, executorsLoaded })}
            api={api} sending={sending} canSend={body.trim().length > 0 && !boundBrief.isInvalid} onSend={() => { if (!boundBrief.isInvalid) send() }}
            {...(recommendationId === undefined ? {} : { waitingText: waitingCopy(elapsed), idleText: ACCEPT_SEND })}
          />
        </RoomToolbar>
      </RoomCompose>
      {linkedDraft !== undefined && (
        <div data-draft-note={linkedDraft.recommendationId} role="note" style={{ fontSize: 12, color: T.secondary }}>
          ⓘ {linkedDraft.note}：发出即确认这条推荐
          {linkedDraft.warning !== undefined && <div data-draft-warning="" style={{ color: T.warnLabel }}>⚠ {linkedDraft.warning}</div>}
          {linkedDraft.targetHint !== undefined && <div data-draft-target-defaulted="" style={{ color: T.warnLabel }}>⚠ {linkedDraft.targetHint}</div>}
          <FindingBriefBar count={linkedDraft.findingCount} dropped={briefDroppedOf(briefDroppedFor, linkedDraft.recommendationId)}
            onDrop={on => { editScope({ briefDroppedFor: on ? linkedDraft.recommendationId : undefined }) }} />
          {draftMissing.map(m => (
            <div key={m.text} data-draft-precheck="" style={{ color: T.warnLabel }}>⚠ {m.text}<span data-precheck-remedy="" style={{ marginLeft: 8 }}>补救：{m.remedy}；或改行为（如讨论）</span></div>
          ))}
        </div>
      )}
      {notice !== undefined && <div role="alert" data-rejection={notice.code} style={{ color: notice.code === 'no_mention' ? T.warnLabel : T.error, fontSize: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>{notice.text}</span>
        {recommendationId !== undefined && (notice.rule === 'model_manual_only' || (notice.code === 'precondition_changed' && notice.text.includes('仅手动派工'))) && (
          <button type="button" data-switch-manual-dispatch="" onClick={() => { setLinked(undefined); setDraftMode(undefined); setNotice(undefined) }} style={{ padding: '2px 8px', borderRadius: 6, border: `1px solid ${T.border}`, background: T.layer2, color: T.label, fontSize: 12, cursor: 'pointer' }}>改为手动派工</button>
        )}
      </div>}
    </section>
  )
}
