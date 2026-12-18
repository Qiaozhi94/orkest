/**
 * F015 T024（`FR-010`, `IR-001`, `UX-001`–`UX-003`）—— `task.view` 的 `resources` 条目：资源视图（上「产出」、下「变更」，
 * 插件交互稿 `ui/tests/orkest-artifact/`）。owner props = `{ taskId, focus? }`（Core 传入）+ 注入的连接状态。
 *
 * focus 只在打开 / 变化时定位一次（`focusKeyOf` 变了才算新的一次），不是状态来源：定位之后用户怎么展开收起都与它无关。
 * 视图本身只读：「预览恢复」「导出补丁」不写工作区；「登记为产出」经本插件 Remote 生成 revision（内容取自派工后快照）。
 * @module @qiaozhi/orkest-artifact/client/resources-view
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { WorkspaceChangeSet } from '@qiaozhi/orkest-contracts'
import type { TaskViewFocus, TaskViewNavigation } from '@qiaozhi/orkest-contracts/client'

import { ChangesPart } from './changes-part.tsx'
import type { ChangesHandlers, ChangesState } from './changes-part.tsx'
import type { ConnectionStore } from './connection.ts'
import { saveBase64, saveText } from './download.ts'
import { focusKeyOf, resolveFocus } from './focus-model.ts'
import { OutputsPart } from './outputs-part.tsx'
import type { ContentQuery, OutputsHandlers, OutputsState } from './outputs-part.tsx'
import { diffBodyOf, hasHistoricalRevisionOpen, patchTooLargeText, registerNoticeOf, rejectedNotesOf, restoreViewOf, shouldShowQuoteBlockedNotice } from './resources-model.ts'
import type { DiffBody, RestoreView } from './resources-model.ts'
import { S, T } from './styles.ts'
import { useResources } from './use-resources.ts'

export interface ResourcesViewProps {
  readonly taskId: string
  readonly focus?: TaskViewFocus
  readonly navigate?: (to: TaskViewNavigation) => void
  readonly connection: ConnectionStore
}

const TOAST_MS = 2600
const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const toggled = (set: ReadonlySet<string>, key: string): Set<string> => { const next = new Set(set); if (next.has(key)) next.delete(key); else next.add(key); return next }

export function ResourcesView(props: ResourcesViewProps) {
  const conn = useSyncExternalStore(props.connection.subscribe, props.connection.getSnapshot)
  const { taskId } = props
  const data = useResources(conn, taskId)
  const [showHistory, setShowHistory] = useState(false)
  const [showChanges, setShowChanges] = useState(false)
  const [selectedId, setSelectedId] = useState<string>()
  const [openRevisions, setOpenRevisions] = useState<ReadonlySet<string>>(new Set())
  const [contents, setContents] = useState<ReadonlyMap<string, ContentQuery>>(new Map())
  const [openFiles, setOpenFiles] = useState<ReadonlySet<string>>(new Set())
  const [diffs, setDiffs] = useState<ReadonlyMap<string, DiffBody>>(new Map())
  const [restore, setRestore] = useState<{ key: string; view?: RestoreView; error?: string } | undefined>(undefined)
  const [patchTooLarge, setPatchTooLarge] = useState<ReadonlyMap<string, string>>(new Map())
  const [toast, setToast] = useState<string | undefined>(undefined)
  const [focusMissed, setFocusMissed] = useState<string | undefined>(undefined)
  const [highlight, setHighlight] = useState<{ revision?: string; dispatch?: string }>({})
  // 本视图「登记为产出」后的定位（带序号：同一 revision 再登记一次也重新定位）；Core 传入的 focus 一变就让位给它。
  const [localFocus, setLocalFocus] = useState<{ readonly focus: TaskViewFocus; readonly n: number } | undefined>(undefined)
  const applied = useRef<string | undefined>(undefined)
  const nodes = useRef(new Map<string, HTMLElement>())
  const now = new Date()

  useEffect(() => {
    if (toast === undefined) return undefined
    const timer = setTimeout(() => { setToast(undefined) }, TOAST_MS)
    return () => { clearTimeout(timer) }
  }, [toast])

  const loadContent = useCallback((ref: string) => {
    const api = conn.artifacts
    if (api === undefined) return
    setContents(m => new Map(m).set(ref, { status: 'loading' }))
    api.revision(taskId, ref).then(
      value => { setContents(m => new Map(m).set(ref, { status: 'done', value })) },
      (error: unknown) => { setContents(m => new Map(m).set(ref, { status: 'error', message: describe(error) })) },
    )
  }, [conn.artifacts, taskId])

  // focus：Core 传入的（打开 / 变化时）或本视图登记后的（定位到新 revision），各自只生效一次；目标所在分区读完才定位。
  const coreKey = focusKeyOf(props.focus)
  useEffect(() => { setLocalFocus(undefined) }, [coreKey])
  const focus = localFocus?.focus ?? props.focus
  const focusKey = localFocus === undefined ? `core:${coreKey}` : `local${String(localFocus.n)}:${focusKeyOf(localFocus.focus)}`
  useEffect(() => {
    if (applied.current === focusKey) return
    const r = resolveFocus(focus, data.outputs, data.changes)
    if (r.kind === 'pending') return
    applied.current = focusKey
    setFocusMissed(r.kind === 'missed' ? r.text : undefined)
    if (r.kind === 'revision') {
      const key = `${r.artifactId}@${String(r.rev)}`
      setSelectedId(r.artifactId)
      setShowHistory(true)
      setHighlight({ revision: key })
      setOpenRevisions(new Set([key]))
      requestAnimationFrame(() => { nodes.current.get(`rev:${key}`)?.scrollIntoView({ block: 'center' }) })
    } else if (r.kind === 'dispatch') {
      setShowHistory(true)
      setShowChanges(true)
      setHighlight({ dispatch: r.dispatchId })
      requestAnimationFrame(() => { nodes.current.get(`grp:${r.dispatchId}`)?.scrollIntoView({ block: 'center' }) })
    } else {
      setHighlight({})
    }
  }, [focusKey, focus, data.outputs, data.changes])

  const sets: readonly WorkspaceChangeSet[] = data.changes.status === 'ready' ? data.changes.value : []
  const rejected = useMemo(() => rejectedNotesOf(sets, data.outputs.status === 'ready' ? data.outputs.value.unregistered : [], data.labelOf),
    [sets, data.outputs, data.labelOf])

  const openDispatch = props.navigate === undefined ? undefined : (dispatchId: string, executionId?: string, outputRefId?: string): void => {
    props.navigate?.({
      kind: 'room',
      dispatchId,
      ...(executionId === undefined ? {} : { executionId }),
      returnFocus: outputRefId !== undefined ? { kind: 'output', outputRefId } : { kind: 'dispatch', dispatchId },
    })
  }
  const files = data.outputs.status === 'ready' ? data.outputs.value.artifacts : []
  const selected = files.find(file => file.id === selectedId) ?? files[0]
  const hasHistorical = selected !== undefined && hasHistoricalRevisionOpen([selected], openRevisions)
  const quoteBlocked = shouldShowQuoteBlockedNotice({ hasHistoricalRevision: hasHistorical, openDiffCount: openFiles.size })

  const outputsState: OutputsState = {
    openRevisions, contents, focusedRevision: highlight.revision,
    overlapWith: executionId => sets.find(s => s.execution_id === executionId)?.overlaps.map(d => data.labelOf(d).ref).join('、') ?? '',
  }
  const outputsOn: OutputsHandlers = {
    selectRevision: key => { setOpenRevisions(new Set([key])); setHighlight({}) },
    download: ref => {
      const api = conn.artifacts
      if (api === undefined) return
      api.download(taskId, ref).then(r => {
        if (r.status === 'ready') { saveBase64(r.name, r.base64); setToast(`已下载 ${r.name}`) } else setToast(`没有下载：${r.message}`)
      }, (error: unknown) => { setToast(`没有下载：${describe(error)}`) })
    },
    ...(openDispatch === undefined ? {} : { openDispatch }),
    refused: reason => { setToast(reason) },
    retry: () => { data.reloadOutputs() },
    revisionRef: (key, el) => { if (el === null) nodes.current.delete(`rev:${key}`); else nodes.current.set(`rev:${key}`, el) },
  }

  const changesState: ChangesState = {
    openFiles, diffs, restoreKey: restore?.key, restore, patchTooLarge, focusedDispatch: highlight.dispatch,
    ...(data.outputs.status === 'ready' ? { artifacts: data.outputs.value.artifacts } : {}),
  }
  const changesOn: ChangesHandlers = {
    toggleFile: (executionId, path) => {
      const key = `${executionId}:${path}`
      setOpenFiles(s => toggled(s, key))
      const api = conn.workspace
      if (openFiles.has(key) || diffs.has(key) || api === undefined) return
      api.diff(executionId, path).then(
        d => { setDiffs(m => new Map(m).set(key, diffBodyOf(d))) },
        (error: unknown) => { setDiffs(m => new Map(m).set(key, { kind: 'notice', notice: 'error', text: `差异暂时读不出来：${describe(error)}` })) },
      )
    },
    preview: (executionId, path) => {
      const key = `${executionId}:${path}`
      setRestore({ key })
      conn.workspace?.restorePreview(executionId, path).then(
        r => { setRestore(cur => (cur?.key !== key ? cur : 'ok' in r ? { key, error: diffBodyOf(r).text ?? r.message } : { key, view: restoreViewOf(r) })) },
        (error: unknown) => { setRestore(cur => (cur?.key !== key ? cur : { key, error: `恢复预览暂时读不出来：${describe(error)}` })) },
      )
    },
    closePreview: () => { setRestore(undefined) },
    register: (set, path) => {
      const api = conn.artifacts
      if (api === undefined) { setToast('产出服务还在启动，稍后重试'); return }
      api.register({ taskId, executionId: set.execution_id, path }).then(r => {
        const notice = registerNoticeOf(r)
        setToast(notice.text)
        const target = notice.focus
        if (target !== undefined) void data.refreshOutputs().then(() => { setLocalFocus(cur => ({ focus: target, n: (cur?.n ?? 0) + 1 })) })
      }, (error: unknown) => { setToast(`没有登记：${describe(error)}`) })
    },
    patch: (set, direction, paths) => {
      const api = conn.workspace
      if (api === undefined) return
      api.patch(set.execution_id, direction, paths).then(r => {
        if ('text' in r) {
          const name = `orkest-${set.dispatch_id}${direction === 'reverse' ? '-reverse' : ''}.patch`
          saveText(name, r.text)
          setToast(`已导出${direction === 'reverse' ? '反向补丁' : '补丁'}：${name}`)
        } else if (r.code === 'patch_too_large') setPatchTooLarge(m => new Map(m).set(set.dispatch_id, patchTooLargeText(r)))
        else setToast(`没有导出：${r.message}`)
      }, (error: unknown) => { setToast(`没有导出：${describe(error)}`) })
    },
    ...(openDispatch === undefined ? {} : { openDispatch }),
    refused: reason => { setToast(reason) },
    retry: () => { data.reloadChanges() },
    groupRef: (dispatchId, el) => { if (el === null) nodes.current.delete(`grp:${dispatchId}`); else nodes.current.set(`grp:${dispatchId}`, el) },
  }

  const changes = <ChangesPart query={data.changes} labelOf={data.labelOf} now={now} state={changesState} on={changesOn} />
  return (
    <div data-resources-root={taskId} style={S.root}>
      {focusMissed !== undefined && <p role="status" data-focus-missed="" style={S.note}>{focusMissed}</p>}
      {toast !== undefined && <p role="status" data-toast="" style={S.toast}>{toast}</p>}
      {quoteBlocked && !hasHistorical && (
        <div data-artifact-quote-blocked="" role="note" style={{ fontSize: 12, padding: '6px 8px', borderRadius: 6, marginBottom: 6, background: T.warnBg, color: T.warnLabel }}>
          历史版本与差异的派工装配暂未开放，当前不可直接引用进派工，不会以最新路径替代。
        </div>
      )}
      <OutputsPart selected={selected} onSelect={id => {
        if (selected?.id !== id) { setShowHistory(false); setShowChanges(false) }
        setSelectedId(id); setOpenRevisions(new Set()); setHighlight({})
      }} loadContent={loadContent} query={data.outputs} rejected={rejected} labelOf={data.labelOf} now={now}
        state={outputsState} on={outputsOn} historyOpen={showHistory} onHistory={setShowHistory} />
      {selected && selected.revisions.length > 0 && data.changes.status === 'ready' ? (
        <details data-workspace-changes="" hidden={!showHistory} open={showChanges} onToggle={e => { setShowChanges(e.currentTarget.open) }}>
          <summary style={{ cursor: 'pointer', fontSize: 13 }}>工作区变更 · {sets.length}</summary>
          {changes}
        </details>
      ) : changes}
    </div>
  )
}
