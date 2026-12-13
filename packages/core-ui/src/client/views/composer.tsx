/**
 * 唯一输入框（T025 / T040，spec UX-001 / FR-003 / FR-011 / FR-012）：
 * - @ 选择：Room 已有成员，或某个执行组合的默认成员；发送只调 `send`，成员在飞时由 Core 分流为引导；
 * - F033 T058：发送键随状态变化（停止 / 撤销 / 在跑成员列表 / 发送），见 `send-key-model.ts`；在飞区已撤掉（D-022）；
 * - 推荐由用户主动填入。日常追问沿用本轮收件人，未选目标时向会话主理人发送。
 * - 在 @ 选择旁只读显示所选成员执行器的额度三态；窗口打满写明后果，但**不拦派工、不换组合**；
 * - F004：「模式 ▾」打开派工弹窗（dispatch-panel.tsx）——模式、会给它什么、覆盖、缺项预检；发送时带上模式、覆盖、
 *   被验证对象（总是显式传入弹窗里显示的那一条，DOC-023）与粘贴标记。
 * @module @qiaozhi/orkest-core-ui/client/views/composer
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, ExecutorStatus, RoomView } from '@qiaozhi/orkest-core-service/types'
import type { CoreApi } from '../data/api.ts'

import type { ContextPreview, PasteMark } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../data/api.ts'
import type { Loadable, WorkbenchStore } from '../data/store.ts'
import { withComboObserved } from '../copy.ts'
import { instancePickOf } from '../instance-pick.ts'
import { InstancePickRow } from './instance-pick-row.tsx'
import { FindingBriefBar } from './finding-brief-bar.tsx'
import { behaviorOptionsOf, currentPreviewOf, defaultModeOf, draftFor, draftPrecheckOf, modeLabelOf, normalizePasted, pasteMarksOf, subjectPathsOf, verifySubjectOf } from '../dispatch-model.ts'
import type { Draft, WorkMode } from '../dispatch-model.ts'
import { expectFirstPaint } from '../metrics.ts'
import { ACCEPT_SEND, draftOf, liveLinkOf, pendingRecommendationsOf, recommendationIdForSend } from '../draft-model.ts'
import type { Draft as RecommendationDraft } from '../draft-model.ts'
import { isSendEnter, sendKeyOf } from '../send-key-model.ts'
import type { InflightItem } from '../send-key-model.ts'
import { currentRecipientsOf, roomLeadOf, targetsOf } from '../targets.ts'
import type { FollowedRecipients, Target } from '../targets.ts'
import { DispatchPanel } from './dispatch-panel.tsx'
import { SendKey } from './send-key.tsx'
import { useAutoHeight } from './composer-autosize.ts'
import { useElapsed, waitingCopy } from './use-elapsed.ts'
import { T } from './styles.ts'
import { Quota } from './composer-quota.tsx'
import { briefDroppedOf, linkExtrasOf, previewBriefOf, previewDispatchKeyOf, readComposerMode, rememberComposerMode, sendBlockOf } from './composer-model.ts'
import { ComposerWarnings } from './composer-warnings.tsx'
import { MentionPicker } from './combo-picker/mention-picker.tsx'
import { randomId } from '../random-id.ts'
import { ComposerAdvice } from './composer-advice.tsx'
import type { ActionRunner } from './task/action-model.ts'
import { executeOptionOf } from '../execute-option.ts'
import { useComposerScope } from './composer-scope.ts'

export function Composer({ roomId, view, combos, executors, executorsLoaded, store, api, inflight, runner, draftRequest, hero = false, leadingTools, seed, onDraftChange }: {
  roomId: string; view: RoomView; combos: readonly ComboOption[]; executors: readonly ExecutorStatus[]; executorsLoaded: boolean; store: WorkbenchStore
  /** F033 T058：发送键的停止 / 撤销直调 Core；在飞派工（含乐观行）决定发送键形态。 */
  api: CoreApi | undefined; inflight: readonly InflightItem[]
  runner?: ActionRunner | undefined
  /** F033 T043：推荐行「放进输入框」的请求。 */
  draftRequest?: { readonly dispatchId: string; readonly nonce: number }
  /** 新建会话的居中形态（room-hero）：不画顶边分隔线。 */
  hero?: boolean
  /** F038（FR-007，任务内新建页）：工具行最前面的控件（「＋ 附加」、只读审批档等）。 */
  leadingTools?: ReactNode
  /** F038：外部填入（快捷起手 / 本机草稿）——`nonce` 变了就把 `body` 填进输入框并设行为；不发送。 */
  seed?: { readonly nonce: number; readonly body: string; readonly mode?: WorkMode }
  /** F038：输入框正文变化（任务内新建页据此把草稿存本机、判断快捷起手要不要先确认）。 */
  onDraftChange?: (body: string) => void
}) {
  const [body, setBody] = useState('')
  const [selection, setPicked] = useState<readonly Target[] | undefined>()
  const [following, setFollowing] = useState<FollowedRecipients>()
  const [notice, setNotice] = useState<{ code: string; text: string } | undefined>()
  const [sending, setSending] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(inputRef, body)
  // 发送中闸门用 ref：同一刻的第二次按键拿不到已更新的 state（CODE-015）。
  const sendingRef = useRef(false)
  const draftRevision = useRef(0)
  const markEdited = (): void => { draftRevision.current += 1 }
  // 同一份草稿（正文 + 收件人）沿用同一个 clientMessageId：传输失败后重试走服务端幂等，不会发出第二条。
  const draftId = useRef<Draft | undefined>(undefined)
  const targets = targetsOf(view, combos)
  const picked = selection ?? currentRecipientsOf(following, view, targets)
  const lead = roomLeadOf(view, targets)
  const recipients = picked.length === 0 && lead !== undefined ? [lead] : picked
  // F004 派工弹窗的状态：未选模式 = 按 Q-004 的默认（发送时不带 mode，Core 记 mode_source = default）。
  const [panelOpen, setPanelOpen] = useState(false)
  const [modeMenu, setModeMenu] = useState(false)
  const [chosenMode, setChosenMode] = useState(() => view.room === null ? undefined : readComposerMode(roomId))
  // BUG-20261017014：行为是不是用户自己挑的（推荐草稿带进来的不算），决定「会新开成员」提示要不要出。
  const [draftMode, setDraftMode] = useState<WorkMode | undefined>()
  const [linked, setLinked] = useState<string | undefined>()
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [settingLead, setSettingLead] = useState(false)
  const now = Date.now()
  const draft = linked === undefined ? undefined : draftOf(view, now, linked)
  const pendingIds = pendingRecommendationsOf(view, now).map(d => d.dispatch_id)
  const recommendationId = recommendationIdForSend(linked, picked.length, pendingIds)
  const [rawPreview, setPreview] = useState<Loadable<ContextPreview> | undefined>()
  /** 这份预览是按哪组入参算的（previewKey）；入参变了旧预览不再算数（F004-CODE-009）。 */
  const [previewFor, setPreviewFor] = useState<string | undefined>()
  const [pastes, setPastes] = useState<readonly { start: number; text: string }[]>([])
  // 默认模式以服务端（预览回传，与 send 同一个判定）为准；预览到达前用本地推断占位（F004-CODE-012）。
  const [serverDefault, setServerDefault] = useState<WorkMode | undefined>()
  const defaultMode = serverDefault ?? defaultModeOf(view)
  const startedMode = view.dispatches.filter(d => d.origin === 'user' && d.mode_source === 'user').sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.mode
  const normalMode = chosenMode ?? startedMode ?? (view.room === null ? 'discuss' : undefined)
  const sendMode = recommendationId === undefined ? normalMode : draftMode
  const mode = sendMode ?? defaultMode
  const { scope: { override, subject, pathsText, instance, briefDroppedFor }, clear: clearScope, update: editScope } =
    useComposerScope(JSON.stringify([recipients.map(t => t.key), mode, recommendationId]), markEdited)
  const subjectPaths = mode === 'verify' ? subjectPathsOf(pathsText) : []
  const first = recipients[0]
  /** 仍留在正文里的粘贴片段：按片段重新定位（之后在前面补字也不丢），被改掉的不再算粘贴（F004-CODE-005）。 */
  const liveMarks = pasteMarksOf(body, pastes)
  // F038（任务内新建页）：外部填入——快捷起手 / 本机草稿；正文变化回报给外部。
  useEffect(() => {
    if (seed === undefined) return
    markEdited(); setBody(seed.body); setChosenMode(seed.mode); setNotice(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应新的填入请求（nonce）
  }, [seed?.nonce])
  useEffect(() => { onDraftChange?.(body) }, [body])  // eslint-disable-line react-hooks/exhaustive-deps -- 只在正文变化时回报
  const resetDispatch = (): void => { clearScope(); setDraftMode(undefined); setPastes([]); setPanelOpen(false); setModeMenu(false) }
  const chooseMode = (m: WorkMode): void => {
    markEdited()
    if (recommendationId === undefined) { setChosenMode(m); if (view.room !== null) rememberComposerMode(roomId, m) }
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
    setBody(d.body); setPicked([d.target]); setDraftMode(d.mode); setLinked(d.recommendationId); setNotice(undefined)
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
  // F016-CODE-083：只读条的移除与 brief 的补附都要让预览重取（范围面板与实际发送一致）。
  const previewBrief = previewBriefOf(recommendationId, briefDroppedFor)
  const previewKey = JSON.stringify([roomId, first?.key, mode, override, subject, subjectPaths, recommendationId, previewBrief, previewDispatchKeyOf(view.dispatches)])
  /** 预览对应的身份：目标 + 行为 + 检视对象（含文件）；只有它变了旧预览才作废（F004-CODE-009）。 */
  const previewIdentity = JSON.stringify([roomId, first?.key, mode, subject, subjectPaths, recommendationId])
  // 验证模式弹窗关着也要预览：发送时必须显式带上被验证对象（F004-CODE-002）。
  const wantPreview = first !== undefined && (panelOpen || mode === 'verify')
  useEffect(() => {
    if (first === undefined || !wantPreview) { setPreview(undefined); setPreviewFor(undefined); return undefined }
    let live = true
    const requested = previewIdentity
    store.previewContext({
      roomId, target: first.mention, mode, override, ...(mode === 'verify' && subject !== undefined ? { subjectDispatchId: subject } : {}),
      ...(subjectPaths.length > 0 ? { subjectPaths } : {}),
      ...(recommendationId === undefined ? {} : { recommendationId }),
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

  const toggle = (t: Target): void => {
    markEdited()
    const next = picked.some(x => x.key === t.key) ? picked.filter(x => x.key !== t.key) : [...(selection ?? []), t]
    // 草稿只关联给单一成员的推荐，清空或改成多选即恢复普通派工。
    if (next.length !== 1) { setLinked(undefined); filled.current = undefined }
    setPicked(next)
    setNotice(undefined)
    void store.refreshExecutors()
  }

  const instancePick = recommendationId === undefined ? instancePickOf(view, mode, recipients) : { required: false as const }
  // 换了行为 / 成员后原先的选择不在候选里了 → 视为未选。
  const pickedInstance = instancePick.required && instancePick.options.some(o => o.id === instance) ? instance : undefined

  const send = (): void => {
    if (body.trim().length === 0) return
    if (recipients.length === 0) { setNotice({ code: 'no_mention', text: '此会话还没有可续聊的主理人，请先 @ 一位成员' }); return }
    if (sendingRef.current) return
    // 被验证对象总是显式传入弹窗里显示的那一条（默认值也传），窗口内新结算的实现不会顶替它（DOC-023）；
    // 预览未就绪就不发（F004-CODE-002）——在进入发送闸之前判定，不锁住输入框。
    // 带推荐关联发送：被检视对象由那条推荐决定（服务端确认路径），但要等按推荐算的预检到达（BUG-20260929002）。
    const verifying = recommendationId !== undefined ? { ready: mode !== 'verify' || preview !== undefined, subject: undefined } : verifySubjectOf(mode, subject, preview?.status === 'ready' ? preview.value : undefined)
    // F016-CODE-026：缺项预检 → 须选归入而未选 → 被验证对象未就绪，判定只在 sendBlockOf（有单测）。
    const block = sendBlockOf({ draftMissing, instanceRequired: instancePick.required, instanceDivergent: instancePick.required && instancePick.divergent === true, pickedInstance, verifyReady: verifying.ready })
    if (block !== undefined) { setNotice(block); return }
    const shownSubject = verifying.subject
    const marks = pasteMarks()
    sendingRef.current = true
    const submittedRevision = draftRevision.current
    // 同一份草稿重试沿用首次的 id 与被验证对象（F004-CODE-016）：预览刷新出新的默认对象不算改草稿。
    const draft = draftFor(draftId.current, { roomId, body, targets: recipients.map(t => t.key), mode: sendMode, override, chosenSubject: subject, marks, paths: subjectPaths }, shownSubject, randomId)
    draftId.current = draft
    const clientMessageId = draft.id
    const clickedAt = performance.now()
    setSending(true)
    setNotice(undefined)
    const extra = {
      ...(sendMode === undefined ? {} : { mode: sendMode }),
      ...(override.removed.length > 0 || override.expanded ? { override } : {}),
      ...(mode === 'verify' && draft.subject !== undefined ? { subjectDispatchId: draft.subject } : {}),
      ...(subjectPaths.length > 0 ? { subjectPaths } : {}),
      ...(marks.length > 0 ? { pasteMarks: marks } : {}),
      ...linkExtrasOf({ pickedInstance, recommendationId, briefDroppedFor }),
    }
    store.send({ roomId, clientMessageId, body, mentions: recipients.map(t => t.mention), ...extra, ...(recommendationId === undefined ? {} : { recommendationId }) }, ids => { expectFirstPaint(ids, clickedAt) })
      .then(result => {
        if (result.ok) {
          if (recommendationId === undefined) setHidden(prev => new Set([...prev, ...pendingIds]))
          draftId.current = undefined
          if (draftRevision.current !== submittedRevision) return
          if (recommendationId === undefined) {
            setFollowing({ messageId: result.message.message_id, targets: recipients.map((t, i) => {
              const id = result.message.mentions[i]
              return id === undefined ? t : { ...t, key: `p:${id}`, mention: { participantId: id } }
            }) })
          }
          filled.current = undefined; setBody('')
          setPicked(undefined); setLinked(undefined); resetDispatch(); return
        }
        if (draftRevision.current === submittedRevision) setNotice({ code: result.code, text: result.message })
      }, (e: unknown) => { if (draftRevision.current === submittedRevision) setNotice({ code: 'transport', text: e instanceof Error ? e.message : String(e) }) })
      .finally(() => { sendingRef.current = false; setSending(false) })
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
  return (
    <section aria-label="输入框" data-composer="" data-composer-hero={hero ? '' : undefined} style={{ borderTop: hero ? 'none' : `1px solid ${T.border}`, padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <ComposerWarnings view={view} mode={mode} modeChosen={draft === undefined && (chosenMode !== undefined || startedMode !== undefined)} picked={recipients} onContinue={chooseMode} />
      {panelOpen && (
        <DispatchPanel
          view={view} targetLabel={first?.label} targetComboRef={first?.comboRef} mode={mode} defaultMode={defaultMode}
          onMode={chooseMode} preview={preview} override={override} onOverride={value => { editScope({ override: value }) }}
          subjectDispatchId={subject} onSubject={value => { editScope({ subject: value }) }} subjectPathsText={pathsText} onSubjectPaths={value => { editScope({ pathsText: value }) }} onClose={() => { setPanelOpen(false) }}
        />
      )}
      <InstancePickRow pick={instancePick} value={pickedInstance} onPick={value => { editScope({ instance: value }) }} />
      <ComposerAdvice view={view} combos={combos} runner={runner} hidden={hidden} linked={linked} onFill={id => { const next = draftOf(view, Date.now(), id); if (next !== undefined) applyDraft(next) }} />
      {/* 2026-10-12：照 dsh 原生输入框（ui-conversation InputBar）——一张圆角卡片：已选成员在上、编辑区居中、工具行收进卡片底部，发送键在右下角。 */}
      <div data-composer-card="" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 12, border: `1px solid ${T.border2}`, background: T.bg }}>
        {picked.length > 0 && (
          <div data-mention-chips="" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {picked.map(t => (
              <span key={t.key} data-mention-chip={t.key} style={{ padding: '2px 8px', borderRadius: 10, background: T.tint, fontSize: 12 }}>
                @{t.label} <button type="button" aria-label={`移除 ${t.label}`} onClick={() => { toggle(t) }} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={inputRef} rows={2} aria-label="消息" data-orkest-composer-input="" value={body} placeholder={picked.length > 0 ? '写下你的消息' : lead === undefined ? '@ 一位成员，写下你的消息' : `发送给主理人 ${lead.label}，或 @ 其他成员`}
          onChange={e => { markEdited(); setBody(e.target.value) }}
          onPaste={e => {
            const text = normalizePasted(e.clipboardData.getData('text'))
            const start = e.currentTarget.selectionStart
            if (text.length > 0) { markEdited(); setPastes(prev => [...prev, { start, text }]) }
          }}
          onKeyDown={e => { if (isSendEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) { e.preventDefault(); send() } }}
          style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'none', font: 'inherit', lineHeight: 1.5, padding: '2px 4px', border: 'none', outline: 'none', background: 'transparent', color: T.label }}
        />
        <div data-composer-toolbar="" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', position: 'relative' }}>
          {leadingTools}
          <Button size="sm" variant="outline" data-mode-button={mode} aria-expanded={modeMenu} onClick={() => { setModeMenu(o => !o); setPanelOpen(false) }}>行为：{modeLabelOf(mode, view)} ▾</Button>
          {modeMenu && (
            <div data-mode-menu="" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} onKeyDown={event => { if (event.key === 'Escape') setModeMenu(false) }}>
              {behaviorOptionsOf(view).map(item => {
                const gate = item.mode === 'execute' ? executeOptionOf(view, first?.comboRef) : undefined
                return <Button key={item.mode} size="sm" variant={item.mode === mode ? 'primary' : 'outline'} data-mode-choice={item.mode} disabled={gate?.disabled === true} title={gate?.disabled === true ? gate.reason : undefined} onClick={() => { chooseMode(item.mode) }}>{item.label}</Button>
              })}
            </div>
          )}
          <Button size="sm" variant="ghost" data-context-settings="" aria-expanded={panelOpen} onClick={() => { setPanelOpen(o => !o); setModeMenu(false) }}>高级上下文设置</Button>
          <MentionPicker combos={combos} targets={targets} executors={executors} picked={picked} leadId={lead?.key} tier={view.approvalTier}
            onOpen={() => { void store.refreshExecutors() }} onPick={toggle} />
          {recipients.length === 1 && <Quota executor={quotaExecutor} />}
          {lead !== undefined && members.length > 1 && api !== undefined && (
            <select aria-label="会话主理人" data-room-lead="" value={lead.key.slice(2)} disabled={settingLead} onChange={e => { changeLead(e.currentTarget.value) }}
              style={{ maxWidth: 180, font: 'inherit', fontSize: 12, color: T.secondary, background: T.bg, border: `1px solid ${T.border2}`, borderRadius: 6 }}>
              {members.map(t => <option key={t.key} value={t.key.slice(2)}>主理人 · {t.label}</option>)}
            </select>
          )}
          <span style={{ flex: '1 1 auto' }} />
          <SendKey
            model={sendKeyOf({ body, pickedCount: picked.length, pickedParticipantIds: picked.flatMap(t => (t.key.startsWith('p:') ? [t.key.slice(2)] : [])), inflight, executors, executorsLoaded })}
            api={api} sending={sending} canSend={body.trim().length > 0} onSend={send}
            {...(recommendationId === undefined ? {} : { waitingText: waitingCopy(elapsed), idleText: ACCEPT_SEND })}
          />
        </div>
      </div>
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
      {notice !== undefined && <div role="alert" data-rejection={notice.code} style={{ color: notice.code === 'no_mention' ? T.warnLabel : T.error, fontSize: 12 }}>{notice.text}</div>}
    </section>
  )
}
