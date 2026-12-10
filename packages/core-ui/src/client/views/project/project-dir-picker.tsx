/**
 * F042 T011（`FR-003`、`UX-002`）—— 三入口共用的目录选择：新建项目、添加参考仓、改主目录。
 * 从 BUG-20261109002 的新建项目对话框抽出：网页内浏览（dsh `directoryPicker` 的 browse 形态）/ 系统选择器（native 形态）/ 宿主不提供选择，
 * 选中即经 `inspectProjectDir`（带 `entry` / `projectId`）只读检查；「最近目录」打开时逐条复核，失效或冲突置灰。
 * BUG-20261112004（clowder 切换式）：「最近目录」与网页内浏览二选一、占同一块固定高度的目录区（`.dir-view`，长列表只在区内滚动）——
 * 有最近目录（或还在读）先显示最近目录，没有直接显示浏览；切换钮（浏览… / 最近目录，系统选择器形态换成「选择目录…」）在目录区上方的机器说明那一行右边。
 * BUG-20261201001（用户 2026-12-01：不许用户自行粘贴，只能打开选择器选目录；参考 multica）：**没有路径输入框**，目录只经选择器（浏览、
 * 系统选择器、最近目录）得到，选哪个就是哪个；目录区上方写明是哪台机器上的目录（运行时主机名，WSL 带发行版），浏览器不在那台机器上时
 * 同一行接一句短提示（lab 运行、gp 打开；完整解释在悬停提示）；WSL 且同机时给「Windows 盘」入口（挂载点取自 `/proc/mounts`）；选中后是 multica 式卡片（目录名、
 * 完整路径、机器、清除）。宿主不提供选择时只能从最近目录里选，不再给粘贴框兜底。
 * 锚点：根 `[data-dir-picker=<entry>]`（`data-dir-view` = recent / browse，当前显示的一边）、机器说明 `[data-dir-host]`（别的电脑上打开
 * 另有 `[data-dir-host-remote]`）、目录区 `[data-dir-view-area]`、切换钮 `[data-dir-view-toggle]`、Windows 盘 `[data-dir-drive=<盘符>]`、
 * 检查通过 `[data-dir-picker-selected=<真实路径>]`、清除 `[data-dir-picker-clear]`、被拒 `[data-dir-picker-reason=<码>]`（文本是给人看的原因）、
 * 最近目录 `[data-recent-dir=<路径>]`。BUG-20261109002 的 `data-project-new-*` 锚点照旧挂着（既有旅程用）。
 * 纯逻辑在 `project-new-model.ts` / `project-recent-dirs.ts`。
 * @module @qiaozhi/orkest-core-ui/client/views/project/project-dir-picker
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { ProjectDirInspection, RuntimeHost } from '@qiaozhi/orkest-core-service/types'

import { isRejection } from '../../data/api.ts'
import type { ProjectsApi } from '../../data/api.ts'
import type { DirectoryListing, DirectoryPickerApi } from '../../data/directory-picker-api.ts'
import { homeShortOf } from '../runtime/runtime-model.ts'
import { NEW_PROJECT_COPY as C, dirReasonOf, drivesShownOf, hostLabelOf, hostNoticeOf, inspectionLinesOf, listFailureOf, sameMachineOf, visibleEntriesOf } from './project-new-model.ts'
import { recentVerdictOf } from './project-recent-dirs.ts'
import type { DirPickerEntry, RecentVerdict } from './project-recent-dirs.ts'

export type Mode = 'browse' | 'native' | 'none'
/** 目录区当前显示的一边（BUG-20261112004）。 */
export type DirView = 'recent' | 'browse'
type Check = { readonly status: 'idle' } | { readonly status: 'checking' } | { readonly status: 'ok'; readonly inspection: ProjectDirInspection } | { readonly status: 'error'; readonly code: string; readonly text: string }
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const LINE_MARK = { ok: '✓', warn: '!', block: '✕' } as const
const baseName = (p: string): string => p.split('/').filter(Boolean).pop() ?? p

/** 网页内目录浏览（参考 Clowder DirectoryBrowser）：当前所在目录即选中的目录。 */
function DirectoryBrowser({ listing, loading, failure, onOpen, onCreate }: {
  listing: DirectoryListing | undefined
  loading: boolean
  failure: string | undefined
  onOpen: (path: string) => void
  onCreate: (name: string) => Promise<string | undefined>
}) {
  const [showHidden, setShowHidden] = useState(false)
  const [mkdir, setMkdir] = useState<{ readonly name: string; readonly error?: string } | undefined>()
  const entries = listing === undefined ? [] : visibleEntriesOf(listing.entries, showHidden)
  const create = async (): Promise<void> => {
    if (mkdir === undefined || mkdir.name.trim() === '') return
    const error = await onCreate(mkdir.name.trim())
    setMkdir(error === undefined ? undefined : { ...mkdir, error })
  }
  return (
    <div className="dir-browser" data-project-new-browser="">
      <nav className="dir-crumbs" aria-label={C.dirLabel}>
        {listing?.crumbs.map((c, i) => (
          <span key={c.path} style={{ display: 'contents' }}>
            {i > 0 && listing.crumbs[i - 1]?.name !== '/' && <i aria-hidden="true">/</i>}
            <button type="button" data-dir-crumb={c.path} aria-current={c.path === listing.path ? 'location' : undefined} onClick={() => { onOpen(c.path) }}>{c.name === '/' ? '/' : c.name}</button>
          </span>
        ))}
      </nav>
      <div className="dir-list" role="list">
        {loading && listing === undefined && <p className="dir-note">{C.loading}</p>}
        {failure !== undefined && <p className="dir-note error" role="alert" data-dir-error="">{failure}</p>}
        {listing !== undefined && entries.length === 0 && <p className="dir-note">{C.emptyDir}</p>}
        {entries.map(e => (
          <button key={e.path} type="button" role="listitem" className={e.hidden ? 'dir-entry hidden-entry' : 'dir-entry'} data-dir-entry={e.name} title={e.path} onClick={() => { onOpen(e.path) }}>
            <span aria-hidden="true">📁</span><span>{e.name}</span>
          </button>
        ))}
        {listing?.truncated === true && <p className="dir-note">{C.truncated}</p>}
      </div>
      <div className="dir-tools">
        {mkdir === undefined
          ? <button type="button" className="pane-action" data-dir-mkdir="" disabled={listing === undefined} onClick={() => { setMkdir({ name: '' }) }}>{C.mkdir}</button>
          : (
            <>
              <input type="text" data-dir-mkdir-name="" placeholder={C.mkdirPlaceholder} value={mkdir.name} autoFocus
                onChange={e => { setMkdir({ name: e.target.value }) }}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void create() } if (e.key === 'Escape') { e.stopPropagation(); setMkdir(undefined) } }} />
              <button type="button" className="pane-action" data-dir-mkdir-confirm="" disabled={mkdir.name.trim() === ''} onClick={() => { void create() }}>{C.mkdirConfirm}</button>
              <button type="button" className="pane-action" onClick={() => { setMkdir(undefined) }}>{C.cancel}</button>
              {mkdir.error !== undefined && <span className="fm-hint error" role="alert" data-dir-mkdir-error="">{mkdir.error}</span>}
            </>
          )}
        <label><input type="checkbox" data-dir-show-hidden="" checked={showHidden} onChange={e => { setShowHidden(e.target.checked) }} />{C.showHidden}</label>
      </div>
    </div>
  )
}

/** 最近目录：打开时逐条复核（带当前入口），失效或冲突的置灰写原因、不能选。 */
function RecentDirs({ entry, projectId, projects, recent, onPick }: { entry: DirPickerEntry; projectId: string | undefined; projects: ProjectsApi; recent: readonly string[] | undefined; onPick: (path: string) => void }) {
  const [verdicts, setVerdicts] = useState<ReadonlyMap<string, RecentVerdict>>(new Map())
  const key = recent?.join('\n')
  useEffect(() => {
    let live = true
    setVerdicts(new Map())
    for (const path of recent ?? []) {
      projects.inspectDir({ path, entry, ...(projectId === undefined ? {} : { projectId }) }).then(r => {
        if (live) setVerdicts(prev => new Map(prev).set(path, recentVerdictOf(r)))
      }, () => { /* 复核失败不置灰：选中时还会再检查一次 */ })
    }
    return () => { live = false }
  }, [key, entry, projectId, projects])
  return (
    <div className="dir-recent" data-dir-recent="">
      <p className="dir-recent-h">{C.recent}</p>
      <div className="dir-list" role="list">
        {recent === undefined && <p className="dir-note">{C.loading}</p>}
        {recent?.length === 0 && <p className="dir-note">{C.recentEmpty}</p>}
        {recent?.map(path => {
          const v = verdicts.get(path)
          return (
            <button key={path} type="button" role="listitem" className="dir-entry recent" data-recent-dir={path} title={path} disabled={v?.ok === false} onClick={() => { onPick(path) }}>
              <span aria-hidden="true">📁</span><span><b>{baseName(path)}</b><small>{homeShortOf(path)}</small></span>
              {v?.ok === false && <small className="dir-recent-why">{v.reason}</small>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** 浏览器所在的地址（测试里没有 `location`）。 */
const pageHostname = (): string => (globalThis as { location?: { hostname?: string } }).location?.hostname ?? ''

export function DirectoryPicker({ entry, projectId, projects, directoryPicker, recent, label, onChange, onModeChange }: {
  entry: DirPickerEntry
  projectId?: string | undefined
  projects: ProjectsApi
  directoryPicker: DirectoryPickerApi | undefined
  /** 已按入口排除过的最近目录（`recentCandidatesOf`）；项目列表还没读到为 undefined。 */
  recent: readonly string[] | undefined
  label: string
  /** 检查通过的目录（被拒、检查中、没选为 undefined）。 */
  onChange: (inspection: ProjectDirInspection | undefined) => void
  /** 目录选择形态变化（新建对话框把它写在表单的 `data-project-new-mode` 上）。 */
  onModeChange?: (mode: Mode) => void
}) {
  const [mode, setMode] = useState<Mode>(directoryPicker === undefined ? 'none' : 'browse')
  /** 用户点切换钮选过的一边；没点过（undefined）按最近目录有无决定。 */
  const [chosenView, setChosenView] = useState<DirView | undefined>()
  const [listing, setListing] = useState<DirectoryListing | undefined>()
  const [browse, setBrowse] = useState<{ readonly loading: boolean; readonly failure?: string }>({ loading: false })
  const [selected, setSelected] = useState<string | undefined>()
  const [check, setCheck] = useState<Check>({ status: 'idle' })
  /** BUG-20261201001：运行时所在的机器；读不到（旧宿主、未就绪）就不写机器说明。 */
  const [host, setHost] = useState<RuntimeHost | undefined>()
  const [sameMachine] = useState(() => sameMachineOf(pageHostname()))
  const inspectSeq = useRef(0)
  const listAbort = useRef<AbortController | undefined>(undefined)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const scope = projectId === undefined ? { entry } : { entry, projectId }

  const settle = useCallback((next: Check): void => {
    setCheck(next)
    onChangeRef.current(next.status === 'ok' ? next.inspection : undefined)
  }, [])
  const rejected = useCallback((code: string, message: string): Check => ({ status: 'error', code, text: dirReasonOf(code, message).text }), [])

  /** 选中一个目录：服务端只读检查；过期的检查结果丢弃。 */
  const select = useCallback((path: string): void => {
    const seq = ++inspectSeq.current
    setSelected(path); settle({ status: 'checking' })
    projects.inspectDir({ path, ...scope }).then(r => {
      if (seq === inspectSeq.current) settle(isRejection(r) ? rejected(r.code, r.message) : { status: 'ok', inspection: r })
    }, (e: unknown) => { if (seq === inspectSeq.current) settle({ status: 'error', code: 'error', text: errorText(e) }) })
  }, [projects, entry, projectId, settle, rejected])

  /** 清除选中（multica 卡片的 ×）：回到没选的状态；浏览形态再点任何目录即重新选中。 */
  const clear = (): void => {
    ++inspectSeq.current
    setSelected(undefined); settle({ status: 'idle' })
  }

  /** 浏览到一个目录（缺省为主目录）：列出子目录，并把它当作选中的目录。 */
  const open = useCallback((path?: string): void => {
    if (directoryPicker === undefined) return
    listAbort.current?.abort()
    const ctl = new AbortController()
    listAbort.current = ctl
    setBrowse({ loading: true })
    directoryPicker.list(path, ctl.signal).then(l => {
      if (ctl.signal.aborted) return
      setListing(l); setBrowse({ loading: false })
      if (path !== undefined) select(l.path)
    }, (e: unknown) => {
      if (ctl.signal.aborted) return
      const f = listFailureOf(e)
      if (f.kind === 'error') { setBrowse({ loading: false, failure: f.message }); return }
      setMode(f.kind); setBrowse({ loading: false })
      if (path !== undefined) select(path)
    })
  }, [directoryPicker, select])

  useEffect(() => { if (mode === 'browse') open(undefined); return () => { listAbort.current?.abort() } }, [])
  useEffect(() => { onModeChange?.(mode) }, [mode])
  useEffect(() => {
    let live = true
    projects.runtimeHost().then(r => { if (live && !isRejection(r)) setHost(r) }, () => { /* 读不到机器：不写说明，选择照常 */ })
    return () => { live = false }
  }, [projects])

  const createDir = async (name: string): Promise<string | undefined> => {
    if (directoryPicker === undefined || listing === undefined) return undefined
    try {
      open(await directoryPicker.createDirectory(listing.path, name))
      return undefined
    } catch (e) {
      const f = listFailureOf(e)
      return f.kind === 'error' ? f.message : errorText(e)
    }
  }

  const pickRecent = (path: string): void => { if (mode === 'browse') open(path); else select(path) }
  const pickNative = (): void => {
    directoryPicker?.pick().then(p => { if (p !== null) select(p) }, (e: unknown) => { settle({ status: 'error', code: 'error', text: errorText(e) }) })
  }
  const openDrive = (path: string): void => { setChosenView('browse'); open(path) }

  const inspection = check.status === 'ok' ? check.inspection : undefined
  // 没有网页内浏览（系统选择器 / 宿主不提供）时目录区只有最近目录。
  const view: DirView = mode !== 'browse' ? 'recent' : chosenView ?? (recent === undefined || recent.length > 0 ? 'recent' : 'browse')
  const notice = host === undefined ? undefined : hostNoticeOf(host, sameMachine)
  const drives = mode === 'browse' ? drivesShownOf(host, sameMachine) : []
  const shown = inspection?.resolved_path ?? selected
  return (
    <div className="dir-picker" data-dir-picker={entry} data-project-new-mode={mode} data-dir-view={view}>
      <div className="fm-field">
        <span>{label}<em aria-hidden="true">*</em></span>
        {/* BUG-20261201001：机器说明与切换钮 / 「选择目录…」/ Windows 盘同一行（省出一行给目录区，矮窗口也能浏览）；别的电脑上打开时同一行接一句短提示 */}
        <div className="dir-head">
          <div className="dir-head-row">
            {notice === undefined
              ? <span className="dir-host-title" />
              : (
                <p className="dir-host-title" data-dir-host={host?.hostname} data-dir-host-same={String(sameMachine)} title={notice.remoteHint}>
                  <span aria-hidden="true">🖥</span><span>{notice.title}</span>
                  {notice.remote !== undefined && <span className="dir-host-remote" data-dir-host-remote="">{`· ${notice.remote}`}</span>}
                </p>
              )}
            {mode !== 'none' && (
              <span className="dir-actions">
                {drives.length > 0 && (
                  <span className="dir-drives" data-dir-drives="">
                    <small>{C.drives}</small>
                    {drives.map(d => <button key={d.letter} type="button" className="pane-action" data-dir-drive={d.letter} title={d.path} onClick={() => { openDrive(d.path) }}>{`${d.letter}:`}</button>)}
                  </span>
                )}
                {mode === 'browse' && (
                  <button type="button" className="pane-action" data-dir-view-toggle="" onClick={() => { setChosenView(view === 'recent' ? 'browse' : 'recent') }}>
                    {view === 'recent' ? C.browse : C.recent}
                  </button>
                )}
                {mode === 'native' && <button type="button" className="pane-action" data-project-new-pick="" title={C.pickNativeHint} onClick={pickNative}>{selected === undefined ? C.pickNative : C.pickNativeAgain}</button>}
              </span>
            )}
          </div>
        </div>
        <div className="dir-view" data-dir-view-area="">
          {view === 'recent'
            ? <RecentDirs entry={entry} projectId={projectId} projects={projects} recent={recent} onPick={pickRecent} />
            : <DirectoryBrowser listing={listing} loading={browse.loading} failure={browse.failure} onOpen={p => { open(p) }} onCreate={createDir} />}
        </div>
        {mode === 'none' && <small className="fm-hint" data-dir-picker-none="">{C.noPicker}</small>}
      </div>
      {shown !== undefined && check.status !== 'error' && (
        <div className="dir-selected" data-project-new-selected={shown} data-dir-picker-selected={inspection?.resolved_path} data-project-new-git={inspection?.git.kind} data-project-new-writable={inspection === undefined ? undefined : String(inspection.writable)}>
          <div className="dir-card-head">
            <span aria-hidden="true">📁</span>
            <span className="dir-card-text">
              <span className="dir-card-title"><b data-dir-card-name="">{baseName(shown)}</b>{host !== undefined && <small data-dir-card-host="">{`在 ${hostLabelOf(host)} 上`}</small>}</span>
              <code data-dir-card-path="">{shown}</code>
            </span>
            <button type="button" className="pane-action dir-card-clear" data-dir-picker-clear="" aria-label={C.clearLabel} title={C.clearLabel} onClick={clear}>{C.clear}</button>
          </div>
          {check.status === 'checking' && <p className="fm-hint">{C.checking}</p>}
          {inspection !== undefined && inspectionLinesOf(inspection, entry).map(l => (
            <p key={l.key} className={`dir-line ${l.tone}`} data-project-new-line={l.key} data-tone={l.tone}><span aria-hidden="true">{LINE_MARK[l.tone]}</span><span>{l.text}</span></p>
          ))}
        </div>
      )}
      {check.status === 'error' && <p className="fm-hint error" role="alert" data-dir-picker-reason={check.code} data-project-new-error="">{check.text}</p>}
    </div>
  )
}
