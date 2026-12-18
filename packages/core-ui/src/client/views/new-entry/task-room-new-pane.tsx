/**
 * F038 T019（`FR-007` 任务内上下文 / `UX-003` / `AC-007`）—— 任务内续写草稿页（取代 F011 `FR-005` 的草稿）：
 * 标题「开始一个会话」+ 说明「任务 · <任务名>」+ 项目 chip（置灰）；输入框卡片就是任务会话的 Composer（沿用它的全部派工适配——
 * `startRoom` 带 `taskId`、借同任务已有会话做上下文预览、行为组合实例选择与派工附加字段，见 `task/room-draft.ts`），
 * 卡片工具行最前面加「＋ 附加」与只读「审批档：随任务」；卡片下方是快捷起手（填模板、设行为、不发送，已有内容先确认）。
 * 任务关闭 / 归档时的只读闸由工作台在渲染本组件之前拦截（`composerLockOf`）。草稿按任务存本机。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/task-room-new-pane
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComboOption, ExecutorStatus, RoomView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import type { WorkbenchStore } from '../../data/store.ts'
import type { InflightItem } from '../../send-key-model.ts'
import { Composer } from '../composer.tsx'
import { HeroHeadline } from '../room-hero.tsx'
import { muted, T } from '../styles.ts'
import { writeRoomDraft } from '../room-draft-store.ts'
import { draftRoomKeyOf } from '../task/room-draft.ts'
import { attachmentSignature, bodyWithAttachments, mergeAttachments, rejectedNoticeOf, removeAttachment, ATTACHMENT_LIMITS } from './attachments.ts'
import type { Attachment } from './attachments.ts'
import { readDraft, writeDraft } from './new-entry-draft.ts'
import { clearDraftAfterSend, newEntryCopy } from './new-entry-model.ts'
import type { NewEntryContext } from './new-entry-model.ts'
import { REPLACE_CONFIRM, fillQuickStart, quickStartsOf } from './quick-starts.ts'
import type { QuickStart } from './quick-starts.ts'

const storage = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

export function hasTaskRoomDraft(taskId: string): boolean {
  return readDraft(storage(), { kind: 'room', taskId }).trim().length > 0
}

/** 上段：标题 + 「任务 · 名」（任务内新会话随任务的项目，不选项目）。保留 `data-room-draft-note` 锚点（既有用例定位新会话草稿）。 */
export function TaskRoomHeadline({ taskId, taskTitle }: { taskId: string; taskTitle: string }): ReactNode {
  const copy = newEntryCopy({ kind: 'room', taskId, taskTitle })
  return (
    <>
      <HeroHeadline title={copy.title} subtitle={copy.subtitle} anchor={{ 'data-room-draft-note': '' }} />
    </>
  )
}

export interface TaskRoomComposerProps {
  readonly taskId: string
  readonly taskTitle: string
  readonly view: RoomView
  readonly combos: readonly ComboOption[]
  readonly executors: readonly ExecutorStatus[]
  readonly executorsLoaded: boolean
  /** 草稿 store（`draftStoreOf`：发送 → startRoom 带 taskId、预览借同任务会话）。 */
  readonly store: WorkbenchStore
  readonly api: CoreApi
  readonly inflight: readonly InflightItem[]
}

async function readFiles(files: readonly File[]): Promise<{ name: string; bytes: number; text: string }[]> {
  return Promise.all(files.map(async f => ({ name: f.name, bytes: f.size, text: f.size > ATTACHMENT_LIMITS.maxFileBytes ? '' : await f.text() })))
}

/** 下段：输入框卡片（Composer）+ 附件 + 快捷起手。 */
export function TaskRoomComposer({ taskId, taskTitle, view, combos, executors, executorsLoaded, store, api, inflight }: TaskRoomComposerProps): ReactNode {
  const context = useMemo<NewEntryContext>(() => ({ kind: 'room', taskId, taskTitle }), [taskId, taskTitle])
  const draftRoomId = draftRoomKeyOf(taskId)
  const [attachments, setAttachments] = useState<readonly Attachment[]>([])
  const [attachNotice, setAttachNotice] = useState<string | undefined>()
  const fileGen = useRef(0)
  // 草稿：打开或切换任务时按 taskId 读本机独立草稿，并重置附件与异步读文件代次（F056-CODE-005）。
  const [seed, setSeed] = useState<{ nonce: number; body: string; mode?: 'implement' | 'discuss' | 'verify' } | undefined>(() => {
    const stored = readDraft(storage(), context)
    return stored === '' ? undefined : { nonce: 1, body: stored }
  })
  const current = useRef(seed?.body ?? '')
  useEffect(() => {
    fileGen.current += 1
    setAttachments([])
    setAttachNotice(undefined)
    const stored = readDraft(storage(), context)
    current.current = stored
    setSeed(prev => ({ nonce: (prev?.nonce ?? 0) + 1, body: stored }))
  }, [taskId]) // eslint-disable-line react-hooks/exhaustive-deps -- 切换任务时按新任务重建独立草稿与附件上下文
  const fileInput = useRef<HTMLInputElement>(null)
  // 附件在发送时并入正文；附件变了 clientMessageId 随之变（同 id 异正文会被判冲突）。
  const sig = attachmentSignature(attachments)
  const sendingStore = useMemo<WorkbenchStore>(() => ({
    ...store,
    // 发送成功时**显式**清掉本机草稿与共享室草稿（F038-CODE-040 / F056-CODE-005）。
    async send(input, beforeRender) {
      const result = await store.send(attachments.length === 0 ? input : { ...input, body: bodyWithAttachments(input.body, attachments), clientMessageId: `${input.clientMessageId}-${sig}` }, beforeRender)
      if (clearDraftAfterSend(result)) { current.current = ''; writeDraft(storage(), context, ''); writeRoomDraft(draftRoomId, '') }
      return result
    },
  }), [store, attachments, sig, context, draftRoomId])
  const applyQuick = (q: QuickStart): void => {
    const first = fillQuickStart(current.current, q)
    const applied = 'needsConfirm' in first ? (globalThis.confirm(REPLACE_CONFIRM) ? fillQuickStart(current.current, q, true) : undefined) : first
    if (applied === undefined || 'needsConfirm' in applied) return
    setSeed(prev => ({ nonce: (prev?.nonce ?? 0) + 1, body: applied.template, mode: applied.behavior }))
  }
  const onFiles = (files: readonly File[]): void => {
    const gen = fileGen.current
    void readFiles(files).then(incoming => {
      if (fileGen.current !== gen) return
      const merged = mergeAttachments(attachments, incoming)
      setAttachments(merged.attachments); setAttachNotice(rejectedNoticeOf(merged.rejected))
    })
  }

  const leading = (
    <>
      <Button size="sm" variant="outline" data-new-entry-attach="" title="附加文本文件" onClick={() => { fileInput.current?.click() }}>＋ 附加</Button>
      <input ref={fileInput} type="file" multiple hidden data-new-entry-attach-input="" onChange={e => { onFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
      <Button size="sm" variant="outline" disabled data-new-entry-tier="follow">审批档：随任务</Button>
    </>
  )
  return (
    <div data-new-entry-context="room-in-task" style={{ display: 'flex', flexDirection: 'column' }}>
      {attachments.length > 0 && (
        <div data-new-entry-attachments="" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '0 12px 4px' }}>
          {attachments.map(a => (
            <span key={a.name} data-new-entry-attachment={a.name} title={`${String(a.bytes)} 字节`} style={{ padding: '2px 8px', borderRadius: 10, background: T.tint, fontSize: 12 }}>
              📎 {a.name} <button type="button" aria-label={`移除 ${a.name}`} onClick={() => { setAttachments(removeAttachment(attachments, a.name)); setAttachNotice(undefined) }} style={{ border: 'none', background: 'none', color: T.secondary, cursor: 'pointer' }}>×</button>
            </span>
          ))}
        </div>
      )}
      {attachNotice !== undefined && <div role="status" data-new-entry-attach-notice="" style={{ ...muted, color: T.warnLabel, padding: '0 12px 4px' }}>{attachNotice}</div>}
      <Composer key={draftRoomId} roomId={draftRoomId} view={view} combos={combos} executors={executors} executorsLoaded={executorsLoaded} store={sendingStore} api={api} inflight={inflight} hero
        leadingTools={leading} {...(seed === undefined ? {} : { seed })}
        onDraftChange={body => { current.current = body; writeDraft(storage(), context, body) }} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '0 12px 8px' }}>
        {quickStartsOf('room').map(q => (
          <button key={q.id} type="button" data-quick-start={q.id} onClick={() => { applyQuick(q) }}
            style={{ padding: '2px 10px', borderRadius: 12, border: `1px solid ${T.border2}`, background: 'transparent', color: T.secondary, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>{q.label}</button>
        ))}
      </div>
    </div>
  )
}
