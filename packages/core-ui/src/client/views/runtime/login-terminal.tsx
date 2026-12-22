/**
 * F046 T009 / T011（spec FR-001 / FR-005 / UX-001 / UX-002 / UX-003；design §6）——adapter 页 codex / Claude Code / agy（F047）的登录态行：
 * 「登录」→ 登录弹窗（F046 FR-007）；弹窗里「改用终端」→ 确认层（主机名、命令全文、「不会自动回车」；「只复制命令」「打开终端」）→ 打开主机终端（`host-terminal.ts`）。
 * 跳转前失败在本行下方显示降级区；跳转后失败与「上次被中断」经运行时焦点标记带回（`runtime-focus.ts`），由运行时面传进来显示一次。
 * 复制只在点击时进行，没有剪贴板接口时退化为选中命令（F042 `copyOrSelect`）。本行与确认层没有输入框（授权码在登录弹窗里填，`login-dialog.tsx`）。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/login-terminal
 */
import { useEffect, useRef, useState } from 'react'
import { loginFamilyOf } from '../../login-parse.ts'

import type { RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { degradeReasonOf, openLoginTerminal } from '../../host-terminal.ts'
import type { OpenOutcome } from '../../host-terminal.ts'
import { ORKEST_PANEL_KEY } from '../../panel-key.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import { clearRuntimeFocus, writeRuntimeFocus } from '../../runtime-focus.ts'
import type { DegradeNotice } from '../../runtime-focus.ts'
import { surfaceState } from '../../surface-state.ts'
import { copyOrSelect, selectContents } from '../project/project-copy.ts'
import type { CopyOutcome } from '../project/project-copy.ts'
import { authTextOf, loginCommandFor, loginOfferedFor, RELOGIN_SIGNS_OUT_EXECUTORS, TERMINAL_LOGIN_EXECUTORS } from './runtime-model.ts'
import { Line } from './runtime-parts.tsx'
import { LOGIN_DIALOG_COPY, LoginDialog } from './login-dialog.tsx'
import type { LoginStarter } from './login-dialog.tsx'

export const LOGIN_TERMINAL_COPY = {
  button: '在终端登录',
  noAutoEnter: '不会自动回车，由你在终端里确认执行',
  copyOnly: '只复制命令',
  open: '打开终端',
  opening: '正在打开…',
  copy: '复制命令',
  interrupted: '上次打开终端被中断，命令未填入',
  /** F047：读不到 profile 目录时 agy 没有登录命令（不猜私有目录）。 */
  agyNoProfile: '读不到 Orkest 的 profile 目录，无法给出 agy 私有目录的登录命令',
  copied: { copied: '已复制命令', selected: '已选中命令，按 Ctrl+C 复制', failed: '复制不了，请手动选中命令复制' } satisfies Record<CopyOutcome, string>,
} as const

export type LoginOpener = (executorId: string, command: string) => Promise<OpenOutcome>

/** FR-001：只有这几家有「登录」入口（按执行器决定；何时给见 `loginOfferedFor`，agy 随登录态变）。 */
export const usesTerminalLogin = (executorId: string): boolean => TERMINAL_LOGIN_EXECUTORS.has(loginFamilyOf(executorId))

/** 运行时面用：把宿主注入的 dsh 服务、Core 的 `profileDir` 与竖栏 / 归档回选的取消入口接到 `openLoginTerminal`。 */
export function loginOpenerOf(host: WorkbenchHost | undefined, api: Pick<CoreApi, 'coreFacts'>): LoginOpener {
  return async (executorId, command) => {
    const native = host?.native?.() ?? {}
    const profileDir = await api.coreFacts().then(f => f.profileDir, () => undefined)
    return openLoginTerminal({
      executorId, command,
      deps: {
        ...(native.uiWorkspace === undefined ? {} : { uiWorkspace: native.uiWorkspace }),
        ...(native.workspaces === undefined ? {} : { workspaces: native.workspaces }),
        ...(native.sidebarRight === undefined ? {} : { sidebarRight: native.sidebarRight }),
        ...(native.webTerminals === undefined ? {} : { webTerminals: native.webTerminals }),
        ...(profileDir === undefined ? {} : { profileDir }),
        releaseRailGuard: () => { host?.initialPanelGuard?.userSelected() },
        cancelArchiveKeeper: () => { host?.archiveKeeper?.cancel() },
        writeFocus: writeRuntimeFocus,
        clearFocus: clearRuntimeFocus,
        returnToRuntime: () => { surfaceState.set('runtime'); host?.selectPanel(ORKEST_PANEL_KEY) },
        orkestActive: () => host?.activePanel?.() === ORKEST_PANEL_KEY,
      },
    })
  }
}

/** 复制命令：只在点击时调用；没有剪贴板接口或被拒时选中命令文本。 */
function useCopy(command: string) {
  const code = useRef<HTMLElement>(null)
  const [outcome, setOutcome] = useState<CopyOutcome | undefined>()
  const copy = (): void => { void copyOrSelect(command, globalThis.navigator?.clipboard, () => selectContents(code.current)).then(setOutcome) }
  const hint = outcome === undefined ? null : <small className="rt-why" data-login-terminal-copied={outcome}>{LOGIN_TERMINAL_COPY.copied[outcome]}</small>
  return { code, copy, hint }
}

/**
 * 登录态行：「登录」打开登录弹窗（FR-007，主路径）；弹窗里「改用终端」才出现原确认层（「改用终端」兜底：右栏终端预填，FR-002–FR-005）。
 */
export function LoginTerminalLine({ e, hostname, notice, onOpen, onStart, profileDir, prepareTerminal, dialogControl }: {
  e: RuntimeExecutorView; hostname: string; notice?: DegradeNotice | 'interrupted'; onOpen: LoginOpener | undefined; onStart: LoginStarter | undefined
  /** F047：agy 的登录命令按 Core 的 profileDir 推导私有 HOME。 */
  profileDir?: string
  prepareTerminal?: () => Promise<string>
  dialogControl?: { readonly open: boolean; readonly onChange: (open: boolean) => void }
}) {
  const [localDialog, setLocalDialog] = useState(false)
  const dialog = dialogControl?.open ?? localDialog
  const setDialog = dialogControl?.onChange ?? setLocalDialog
  const [prepared, setPrepared] = useState('')
  const [prepareError, setPrepareError] = useState<string | undefined>()
  // FR-003：预填与显示的是同一条命令——最近一次探测到的 CLI 绝对路径（取不到时裸命令名）
  const command = prepareTerminal === undefined ? loginCommandFor(e.executorId, e.cliPath, profileDir) ?? '' : prepared
  // F047 FR-007：agy 也走弹窗，但只在离线（未登录 / 需要完成首次引导）时给「登录」；读不到 profileDir 时没有命令，写明原因
  const offered = prepareTerminal !== undefined || loginOfferedFor(e)
  const [confirming, setConfirming] = useState(false)
  const [opening, setOpening] = useState(false)
  const confirmCopy = useCopy(command)
  const degradedCopy = useCopy(command)
  const [degraded, setDegraded] = useState<DegradeNotice | undefined>(notice === undefined || notice === 'interrupted' ? undefined : notice)
  // 焦点标记带回的跳转后降级（运行时面挂载后才取到时也要显示）
  useEffect(() => { if (notice !== undefined && notice !== 'interrupted') setDegraded(notice) }, [notice])
  const terminal = async (): Promise<void> => {
    setDialog(false)
    setPrepareError(undefined)
    try {
      if (prepareTerminal !== undefined) setPrepared(await prepareTerminal())
      setConfirming(true)
    } catch (error) {
      setPrepareError(error instanceof Error ? error.message : '无法获取终端登录票据')
    }
  }
  const open = (): void => {
    if (onOpen === undefined) return
    setOpening(true)
    setDegraded(undefined)
    void onOpen(e.executorId, command).then(outcome => {
      setOpening(false)
      setConfirming(false)
      if (outcome.kind === 'degraded' && outcome.stage === 'before-jump') setDegraded({ case: outcome.case, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) })
    }, (error: unknown) => {
      setOpening(false)
      setDegraded({ case: 'terminal-failed', detail: error instanceof Error ? error.message : String(error) })
    })
  }
  return (
    <>
      <Line label="登录态">
        <span>{authTextOf(e)}</span>
        {offered && <button type="button" data-login-start={e.executorId} disabled={onStart === undefined || (prepareTerminal === undefined && command === '')} onClick={() => { setConfirming(false); setDialog(true) }}>{LOGIN_DIALOG_COPY.start}</button>}
        {offered && prepareTerminal === undefined && command === '' && <small className="rt-why" data-login-unavailable="">{LOGIN_TERMINAL_COPY.agyNoProfile}</small>}
        {prepareError !== undefined && <small className="rt-why" role="alert">{prepareError}</small>}
      </Line>
      {dialog && onStart !== undefined && (
        <LoginDialog e={e} hostname={hostname} command={command} start={onStart} onClose={() => { setDialog(false) }} onUseTerminal={() => { void terminal() }} />
      )}
      {confirming && !dialog && (
        <div className="rt-login-confirm" role="dialog" aria-label={`在主机终端登录 ${e.displayName}`} data-login-terminal-confirm={e.executorId}>
          <strong>在主机终端登录 {e.displayName}</strong>
          <p>主机：{hostname}</p>
          <code ref={confirmCopy.code} data-login-terminal-command="">{command}</code>
          <p>{LOGIN_TERMINAL_COPY.noAutoEnter}</p>
          {RELOGIN_SIGNS_OUT_EXECUTORS.has(e.executorId) && e.auth?.state === 'signed_in' && <p className="rt-note warn" data-login-relogin-confirm="">{LOGIN_DIALOG_COPY.relogin}</p>}
          <p className="rt-login-acts">
            {confirmCopy.hint}
            <button type="button" data-login-terminal-copy-only={e.executorId} onClick={confirmCopy.copy}>{LOGIN_TERMINAL_COPY.copyOnly}</button>
            <button type="button" data-login-terminal-open={e.executorId} disabled={opening || onOpen === undefined} onClick={open}>{opening ? LOGIN_TERMINAL_COPY.opening : LOGIN_TERMINAL_COPY.open}</button>
          </p>
        </div>
      )}
      {degraded !== undefined && (
        <div className="rt-note warn rt-login-degraded" role="alert" data-login-terminal-degraded="" data-case={degraded.case}>
          <span>{degradeReasonOf(degraded.case, degraded.detail)}</span>
          <code ref={degradedCopy.code} data-login-terminal-command="">{command}</code>
          <button type="button" data-login-terminal-copy={e.executorId} onClick={degradedCopy.copy}>{LOGIN_TERMINAL_COPY.copy}</button>
          {degradedCopy.hint}
        </div>
      )}
      {notice === 'interrupted' && <p className="rt-note" data-login-terminal-interrupted="">{LOGIN_TERMINAL_COPY.interrupted}</p>}
    </>
  )
}
