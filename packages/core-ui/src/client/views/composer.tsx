/**
 * 唯一输入框（T025 / T040，spec UX-001 / FR-003 / FR-011 / FR-012）：
 * - @ 选择：Room 已有成员，或某个执行组合的默认成员；发送只调 `send`，成员在飞时由 Core 分流为引导；
 * - F033 T058：发送键随状态变化（停止 / 撤销 / 在跑成员列表 / 发送），见 `send-key-model.ts`；在飞区已撤掉（D-022）；
 * - F033 T043：排序第一的待确认推荐派生为草稿（`draft-model.ts`）——输入框空时直接填入，非空只提示替换；带推荐关联发出 = 确认；
 * - 没有 @ 时就地提示，不发请求；`send` 的 typed rejection 原样呈现（码 + 可读原因）；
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
import { currentPreviewOf, defaultModeOf, draftFor, draftPrecheckOf, modeLabelOf, normalizePasted, pasteMarksOf, subjectPathsOf, verifySubjectOf } from '../dispatch-model.ts'
import type { Draft, WorkMode } from '../dispatch-model.ts'
import { expectFirstPaint } from '../metrics.ts'
import { ACCEPT_SEND, DRAFT_REPLACE_HINT, draftOf, liveLinkOf, pendingRecommendationsOf, recommendationIdForSend } from '../draft-model.ts'
import type { Draft as RecommendationDraft } from '../draft-model.ts'
import { isSendEnter, sendKeyOf } from '../send-key-model.ts'
import type { InflightItem } from '../send-key-model.ts'
import { targetsOf } from '../targets.ts'
import type { Target } from '../targets.ts'
import { DispatchPanel, NO_OVERRIDE } from './dispatch-panel.tsx'
import { SendKey } from './send-key.tsx'
import { useAutoHeight } from './composer-autosize.ts'
import { useElapsed, waitingCopy } from './use-elapsed.ts'
import type { ContextOverrideDraft } from './dispatch-panel.tsx'
import { T } from './styles.ts'
import { Quota } from './composer-quota.tsx'
import { briefDroppedOf, linkExtrasOf, previewBriefOf, previewDispatchKeyOf, sendBlockOf } from './composer-model.ts'
import { ComposerWarnings } from './composer-warnings.tsx'
import { MentionPicker } from './combo-picker/mention-picker.tsx'
import { randomId } from '../random-id.ts'

export function Composer({ roomId, view, combos, executors, executorsLoaded, store, api, inflight, draftRequest, hero = false, leadingTools, seed, onDraftChange }: {
  roomId: string; view: RoomView; combos: readonly ComboOption[]; executors: readonly ExecutorStatus[]; executorsLoaded: boolean; store: WorkbenchStore
  /** F033 T058：发送键的停止 / 撤销直调 Core；在飞派工（含乐观行）决定发送键形态。 */
  api: CoreApi | undefined; inflight: readonly InflightItem[]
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
  const [picked, setPicked] = useState<readonly Target[]>([])
  const [notice, setNotice] = useState<{ code: string; text: string } | undefined>()
  const [sending, setSending] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(inputRef, body)
  // 发送中闸门用 ref：同一刻的第二次按键拿不到已更新的 state（CODE-015）。
  const sendingRef = useRef(false)
  // 同一份草稿（正文 + 收件人）沿用同一个 clientMessageId：传输失败后重试走服务端幂等，不会发出第二条。
  const draftId = useRef<Draft | undefined>(undefined)
  const targets = targetsOf(view, combos)
  // F004 派工弹窗的状态：未选模式 = 按 Q-004 的默认（发送时不带 mode，Core 记 mode_source = default）。
  const [panelOpen, setPanelOpen] = useState(false)
  const [chosenMode, setChosenMode] = useState<WorkMode | undefined>()
  // BUG-20261017014：行为是不是用户自己挑的（推荐草稿带进来的不算），决定「会新开成员」提示要不要出。
  const [modeByUser, setModeByUser] = useState(false)
  const [override, setOverride] = useState<ContextOverrideDraft>(NO_OVERRIDE)
  const [subject, setSubject] = useState<string | undefined>()
  // F033：检视对象为文件路径（原样文本）；只在检视时随预览与发送带上。
  const [pathsText, setPathsText] = useState('')
  const [rawPreview, setPreview] = useState<Loadable<ContextPreview> | undefined>()
  /** 这份预览是按哪组入参算的（previewKey）；入参变了旧预览不再算数（F004-CODE-009）。 */
  const [previewFor, setPreviewFor] = useState<string | undefined>()
  const [pastes, setPastes] = useState<readonly { start: number; text: string }[]>([])
  // 默认模式以服务端（预览回传，与 send 同一个判定）为准；预览到达前用本地推断占位（F004-CODE-012）。
  const [serverDefault, setServerDefault] = useState<WorkMode | undefined>()
  const defaultMode = serverDefault ?? defaultModeOf(view)
  const mode = chosenMode ?? defaultMode
  const subjectPaths = mode === 'verify' ? subjectPathsOf(pathsText) : []
  const first = picked[0]
  // F016 T042：须选归入哪个实例时（直接派工），未选不能发送。
  const [instance, setInstance] = useState<string | undefined>()
  // F016 T044：草稿上「附 N 条 Finding」被整条移除——记移除时那条推荐的 id，换了草稿不沿用（F016-CODE-046）。
  const [briefDroppedFor, setBriefDroppedFor] = useState<string | undefined>()
  /** 仍留在正文里的粘贴片段：按片段重新定位（之后在前面补字也不丢），被改掉的不再算粘贴（F004-CODE-005）。 */
  const liveMarks = pasteMarksOf(body, pastes)
  // 覆盖与被验证对象是针对「这个模式 + 这个目标」的预览勾出来的：换目标时一并清空（换模式在 onMode 里清，F004-CODE-004）。
  useEffect(() => { setOverride(NO_OVERRIDE); setSubject(undefined) }, [first?.key])
  // F038（任务内新建页）：外部填入——快捷起手 / 本机草稿；正文变化回报给外部。
  useEffect(() => {
    if (seed === undefined) return
    setBody(seed.body); setChosenMode(seed.mode); setModeByUser(seed.mode !== undefined); setNotice(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应新的填入请求（nonce）
  }, [seed?.nonce])
  useEffect(() => { onDraftChange?.(body) }, [body])  // eslint-disable-line react-hooks/exhaustive-deps -- 只在正文变化时回报
  const resetDispatch = (): void => { setInstance(undefined); setBriefDroppedFor(undefined); setChosenMode(undefined); setOverride(NO_OVERRIDE); setSubject(undefined); setPathsText(''); setPastes([]); setPanelOpen(false) }

  // F033 T043：推荐即草稿。草稿不另存、由 proposed 推荐现算；关联只在「恰好 @ 一位成员」时随发送带上。
  const now = Date.now()
  const draft = draftOf(view, now, draftRequest?.dispatchId)
  const pendingIds = pendingRecommendationsOf(view, now).map(d => d.dispatch_id)
  const [linked, setLinked] = useState<string | undefined>()
  const [offer, setOffer] = useState<RecommendationDraft | undefined>()
  const applied = useRef<string | undefined>(undefined)
  /** 填入时的草稿原样（推荐被拒 / 过期 / 已确认后，用户没动过的草稿随之撤掉，不留残文）。 */
  const filled = useRef<{ body: string; target: string } | undefined>(undefined)
  const applyDraft = (d: RecommendationDraft): void => {
    setBody(d.body); setPicked([d.target]); setChosenMode(d.mode); setModeByUser(false); setLinked(d.recommendationId); setOffer(undefined); setNotice(undefined)
    // 换上一份新草稿：上一份的归入选择与只读条移除不沿用（F016-CODE-046）。
    setInstance(undefined); setBriefDroppedFor(undefined)
    applied.current = d.recommendationId
    filled.current = { body: d.body, target: d.target.key }
    draftId.current = undefined
  }
  const untouched = (): boolean => {
    const f = filled.current
    return f !== undefined && body === f.body && picked.length === 1 && picked[0]?.key === f.target
  }
  useEffect(() => {
    if (draft === undefined) {
      if (untouched()) { setBody(''); setPicked([]); setChosenMode(undefined) }
      filled.current = undefined
      setOffer(undefined); setLinked(undefined); applied.current = undefined
      return
    }
    if (applied.current === draft.recommendationId) return
    if ((body.trim() === '' && picked.length === 0) || untouched()) applyDraft(draft)
    else setOffer(draft)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在草稿换了一条推荐时重算
  }, [draft?.recommendationId])
  useEffect(() => {
    if (draftRequest === undefined) return
    const d = draftOf(view, Date.now(), draftRequest.dispatchId)
    if (d !== undefined) applyDraft(d)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只响应新的「放进输入框」点击
  }, [draftRequest?.nonce])
  // F033-CODE-010：关联的推荐已不再待确认（被拒 / 过期 / 已确认，草稿多半已换成另一条）→ 清掉关联，之后按普通消息发出。
  // 用函数式更新：同一轮里草稿 effect 可能刚把关联换成新推荐，不能被这里按旧 id 清掉。
  const linkedLive = liveLinkOf(linked, pendingIds)
  useEffect(() => {
    if (linked === undefined || linkedLive !== undefined) return
    const stale = linked
    setLinked(cur => (cur === stale ? undefined : cur))
  }, [linked, linkedLive])
  const recommendationId = recommendationIdForSend(linked, picked.length, pendingIds)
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
    const next = picked.some(x => x.key === t.key) ? picked.filter(x => x.key !== t.key) : [...picked, t]
    // FR-013：草稿里的 @ 被删光 → 不再关联推荐（之后再 @ 谁都按普通消息发出，推荐照旧过期）。
    if (next.length === 0) { setLinked(undefined); filled.current = undefined }
    setPicked(next)
    setNotice(undefined)
    void store.refreshExecutors()
  }

  const instancePick = recommendationId === undefined ? instancePickOf(view, mode, picked) : { required: false as const }
  // 换了行为 / 成员后原先的选择不在候选里了 → 视为未选。
  const pickedInstance = instancePick.required && instancePick.options.some(o => o.id === instance) ? instance : undefined

  const send = (): void => {
    if (body.trim().length === 0) return
    if (picked.length === 0) { setNotice({ code: 'no_mention', text: '先 @ 一位成员' }); return }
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
    // 同一份草稿重试沿用首次的 id 与被验证对象（F004-CODE-016）：预览刷新出新的默认对象不算改草稿。
    const draft = draftFor(draftId.current, { roomId, body, targets: picked.map(t => t.key), mode: chosenMode, override, chosenSubject: subject, marks, paths: subjectPaths }, shownSubject, randomId)
    draftId.current = draft
    const clientMessageId = draft.id
    const clickedAt = performance.now()
    setSending(true)
    setNotice(undefined)
    const extra = {
      ...(chosenMode === undefined ? {} : { mode: chosenMode }),
      ...(override.removed.length > 0 || override.expanded ? { override } : {}),
      ...(mode === 'verify' && draft.subject !== undefined ? { subjectDispatchId: draft.subject } : {}),
      ...(subjectPaths.length > 0 ? { subjectPaths } : {}),
      ...(marks.length > 0 ? { pasteMarks: marks } : {}),
      ...linkExtrasOf({ pickedInstance, recommendationId, briefDroppedFor }),
    }
    store.send({ roomId, clientMessageId, body, mentions: picked.map(t => t.mention), ...extra, ...(recommendationId === undefined ? {} : { recommendationId }) }, ids => { expectFirstPaint(ids, clickedAt) })
      .then(result => {
        if (result.ok) { draftId.current = undefined; setBody(''); setPicked([]); setLinked(undefined); resetDispatch(); return }
        setNotice({ code: result.code, text: result.message })
      }, (e: unknown) => { setNotice({ code: 'transport', text: e instanceof Error ? e.message : String(e) }) })
      .finally(() => { sendingRef.current = false; setSending(false) })
  }

  const quotaExecutor = picked.length === 1 ? withComboObserved(executors.find(e => e.executorId === picked[0]?.executorId), combos.find(c => c.comboRef === picked[0]?.comboRef)) : undefined
  return (
    <section aria-label="输入框" data-composer="" data-composer-hero={hero ? '' : undefined} style={{ borderTop: hero ? 'none' : `1px solid ${T.border}`, padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <ComposerWarnings view={view} mode={mode} modeChosen={chosenMode !== undefined && modeByUser} picked={picked} onContinue={m => { setChosenMode(m); setModeByUser(true); setSubject(undefined); setOverride(NO_OVERRIDE) }} />
      {panelOpen && (
        <DispatchPanel
          view={view} targetLabel={first?.label} targetComboRef={first?.comboRef} mode={mode} defaultMode={defaultMode}
          onMode={m => { setChosenMode(m); setModeByUser(true); setSubject(undefined); setOverride(NO_OVERRIDE) }} preview={preview} override={override} onOverride={setOverride}
          subjectDispatchId={subject} onSubject={setSubject} subjectPathsText={pathsText} onSubjectPaths={setPathsText} onClose={() => { setPanelOpen(false) }}
        />
      )}
      <InstancePickRow pick={instancePick} value={pickedInstance} onPick={setInstance} />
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
          ref={inputRef} rows={2} aria-label="消息" data-orkest-composer-input="" value={body} placeholder="@ 一位成员，写下要它做的事"
          onChange={e => { setBody(e.target.value) }}
          onPaste={e => {
            const text = normalizePasted(e.clipboardData.getData('text'))
            const start = e.currentTarget.selectionStart
            if (text.length > 0) setPastes(prev => [...prev, { start, text }])
          }}
          onKeyDown={e => { if (isSendEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) { e.preventDefault(); send() } }}
          style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'none', font: 'inherit', lineHeight: 1.5, padding: '2px 4px', border: 'none', outline: 'none', background: 'transparent', color: T.label }}
        />
        <div data-composer-toolbar="" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', position: 'relative' }}>
          {leadingTools}
          <Button size="sm" variant="outline" data-mode-button={mode} aria-expanded={panelOpen} onClick={() => { setPanelOpen(o => !o) }}>行为：{modeLabelOf(mode, view)} ▾</Button>
          <MentionPicker combos={combos} targets={targets} executors={executors} executorsLoaded={executorsLoaded} picked={picked} tier={view.approvalTier}
            onOpen={() => { void store.refreshExecutors() }} onPick={toggle} effortRefresh={(executorId, model) => store.refreshModelEfforts(executorId, model)} />
          {picked.length === 1 && <Quota executor={quotaExecutor} />}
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
            onDrop={on => { setBriefDroppedFor(on ? linkedDraft.recommendationId : undefined) }} />
          {draftMissing.map(m => (
            <div key={m.text} data-draft-precheck="" style={{ color: T.warnLabel }}>⚠ {m.text}<span data-precheck-remedy="" style={{ marginLeft: 8 }}>补救：{m.remedy}；或改行为（如讨论）</span></div>
          ))}
        </div>
      )}
      {offer !== undefined && offer.recommendationId !== linked && (
        <div data-draft-offer={offer.recommendationId} role="note" style={{ fontSize: 12, color: T.secondary, display: 'flex', gap: 6, alignItems: 'center' }}>
          ⓘ {DRAFT_REPLACE_HINT}（{offer.note}）
          <Button size="sm" variant="outline" data-draft-replace="" onClick={() => { applyDraft(offer) }}>替换</Button>
        </div>
      )}
      {notice !== undefined && <div role="alert" data-rejection={notice.code} style={{ color: notice.code === 'no_mention' ? T.warnLabel : T.error, fontSize: 12 }}>{notice.text}</div>}
    </section>
  )
}
