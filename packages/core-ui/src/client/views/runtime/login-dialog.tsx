/**
 * F046 改版 T027（spec FR-001 / FR-007 / FR-008 / UX-003 / UX-004；design §1 / §4「弹窗登录」）——登录弹窗。
 * 点「登录」即开始：显示授权网址（「打开授权页」新标签页打开、可复制）与 codex 的一次性码；Claude Code 与 agy（F047）给授权码输入框与「提交」；
 * CLI 结束后显示结果。「取消」结束登录进程；「改用终端」退回右栏终端预填（原确认层）。界面不出现终端。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/login-dialog
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import type { RuntimeExecutorView } from '@qiaozhi/orkest-core-service/types'

import type { CoreApi } from '../../data/api.ts'
import { pastesCode } from '../../login-parse.ts'
import { degradeReasonOf, startLoginSession } from '../../login-session.ts'
import type { LoginPhase, LoginSession } from '../../login-session.ts'
import type { WorkbenchHost } from '../../plugin-host.ts'
import { copyOrSelect, selectContents } from '../project/project-copy.ts'
import type { CopyOutcome } from '../project/project-copy.ts'
import { createLoginLauncher } from './login-launch.ts'
import { RELOGIN_SIGNS_OUT_EXECUTORS } from './runtime-model.ts'

export const LOGIN_DIALOG_COPY = {
  start: '登录',
  starting: '正在启动登录…',
  codexHint: '在浏览器打开授权页，输入下面的一次性码（15 分钟内有效）',
  pasteHint: '在浏览器打开授权页，授权后把页面给出的授权码粘贴到下面',
  openUrl: '打开授权页',
  copyUrl: '复制网址',
  copyCode: '复制一次性码',
  codeLabel: '授权码',
  submit: '提交',
  rejected: '授权码无效，请确认完整复制后重新粘贴',
  invalidInput: '授权码只能是一行文字（不超过 512 个字符）',
  verifying: '正在确认登录结果…',
  ok: '已登录',
  failed: '没有登录成功',
  relogin: '重新登录会先注销当前登录，中途取消也无法恢复（需要再登录一次）。',
  reloginGo: '继续登录',
  cancel: '取消',
  close: '关闭',
  useTerminal: '改用终端',
  closingTerminal: '正在关闭登录终端…',
  closeTerminalFailed: '无法确认登录终端已关闭，请关闭弹窗后重试。',
  copied: { copied: '已复制', selected: '已选中，按 Ctrl+C 复制', failed: '复制不了，请手动选中复制' } satisfies Record<CopyOutcome, string>,
} as const

export type LoginStarter = (executorId: string, command: string) => Promise<LoginSession>

/** 运行时面用：把宿主注入的 dsh 服务、Core 的 `profileDir` 与「重新检查」接到 `startLoginSession`。 */
export function loginStarterOf(host: WorkbenchHost | undefined, api: Pick<CoreApi, 'coreFacts' | 'recheckRuntime'>, onChanged: () => void): LoginStarter {
  return async (executorId, command) => {
    const native = host?.native?.() ?? {}
    const profileDir = await api.coreFacts().then(f => f.profileDir, () => undefined)
    return startLoginSession({
      executorId, command,
      deps: {
        ...(native.uiWorkspace === undefined ? {} : { uiWorkspace: native.uiWorkspace }),
        ...(native.workspaces === undefined ? {} : { workspaces: native.workspaces }),
        ...(native.webTerminals === undefined ? {} : { webTerminals: native.webTerminals }),
        ...(profileDir === undefined ? {} : { profileDir }),
        recheck: async () => {
          const view = await api.recheckRuntime(executorId).catch(() => undefined)
          onChanged()
          const auth = view?.executors.find(x => x.executorId === executorId)?.auth
          return auth === undefined ? undefined : { signedIn: auth.state === 'signed_in' }
        },
      },
    })
  }
}

const STARTING: LoginPhase = { kind: 'starting' }
const NO_SESSION = { getSnapshot: () => STARTING, subscribe: () => () => {} }

function CopyButton({ text, label, anchor }: { text: string; label: string; anchor: Record<`data-${string}`, string> }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [outcome, setOutcome] = useState<CopyOutcome | undefined>()
  return (
    <>
      <span ref={ref} hidden>{text}</span>
      <button type="button" {...anchor} onClick={() => { void copyOrSelect(text, globalThis.navigator?.clipboard, () => selectContents(ref.current)).then(setOutcome) }}>{label}</button>
      {outcome !== undefined && <small className="rt-why">{LOGIN_DIALOG_COPY.copied[outcome]}</small>}
    </>
  )
}

function CodeForm({ session, rejected }: { session: LoginSession; rejected: boolean }) {
  const [value, setValue] = useState('')
  const [bad, setBad] = useState(false)
  const submit = (): void => {
    const r = session.submitCode(value)
    setBad(r === 'invalid-input')
    if (r === 'ok') setValue('')
  }
  return (
    <form className="rt-login-codeform" onSubmit={ev => { ev.preventDefault(); submit() }}>
      <label>{LOGIN_DIALOG_COPY.codeLabel}
        <input data-login-code-input="" value={value} autoComplete="off" spellCheck={false} autoCapitalize="off" onChange={ev => { setValue(ev.target.value) }} />
      </label>
      <button type="submit" data-login-submit="" disabled={value.trim() === ''}>{LOGIN_DIALOG_COPY.submit}</button>
      {rejected && !bad && <small className="rt-note warn" role="alert">{LOGIN_DIALOG_COPY.rejected}</small>}
      {bad && <small className="rt-note warn" role="alert">{LOGIN_DIALOG_COPY.invalidInput}</small>}
    </form>
  )
}

function Body({ phase, session, executorId }: { phase: LoginPhase; session: LoginSession | undefined; executorId: string }) {
  if (phase.kind === 'starting') return <p data-login-phase="starting">{LOGIN_DIALOG_COPY.starting}</p>
  if (phase.kind === 'verifying') return <p data-login-phase="verifying">{LOGIN_DIALOG_COPY.verifying}</p>
  if (phase.kind === 'failed') return <p className="rt-note warn" role="alert" data-login-result="failed" data-case={phase.case}>{degradeReasonOf(phase.case, phase.detail)}</p>
  if (phase.kind === 'done') {
    return phase.ok
      ? <p data-login-result="ok">✓ {LOGIN_DIALOG_COPY.ok}</p>
      : <p className="rt-note warn" role="alert" data-login-result="failed">{LOGIN_DIALOG_COPY.failed}{phase.reason === undefined ? '' : `：${phase.reason}`}</p>
  }
  return (
    <div data-login-phase="awaiting-user">
      <p>{pastesCode(executorId) ? LOGIN_DIALOG_COPY.pasteHint : LOGIN_DIALOG_COPY.codexHint}</p>
      <p className="rt-login-acts">
        <a data-login-open-url="" href={phase.url} target="_blank" rel="noopener noreferrer">{LOGIN_DIALOG_COPY.openUrl}</a>
        <CopyButton text={phase.url} label={LOGIN_DIALOG_COPY.copyUrl} anchor={{ 'data-login-copy': 'url' }} />
      </p>
      {phase.code !== undefined && (
        <p className="rt-login-acts">
          <strong className="rt-login-code" data-login-code="">{phase.code}</strong>
          <CopyButton text={phase.code} label={LOGIN_DIALOG_COPY.copyCode} anchor={{ 'data-login-copy': 'code' }} />
        </p>
      )}
      {phase.needsCode && session !== undefined && <CodeForm session={session} rejected={phase.codeRejected === true} />}
    </div>
  )
}

export function LoginDialog({ e, hostname, command, start, onClose, onUseTerminal }: {
  e: RuntimeExecutorView; hostname: string; command: string; start: LoginStarter; onClose: () => void; onUseTerminal: () => void
}) {
  // 一次弹窗一个启动闸（AC-012 / F046-CODE-002）：已登录时先确认——CLI 一启动登录流程就注销现有登录（codex 实测），
  // 「继续登录」之前不启动任何东西；运行时面重渲染换新的 start / command 引用也不重启登录进程
  // 只交给启动闸（不在弹窗里直接调 start）
  const startOnce = useRef(start.bind(null, e.executorId, command)).current
  // 「先注销」确认只对重新登录会注销的执行器（agy 入口只在离线时给，F047 FR-007）
  const signsOut = RELOGIN_SIGNS_OUT_EXECUTORS.has(e.executorId)
  const launcher = useRef(createLoginLauncher<LoginSession>(e.auth, startOnce, signsOut))
  const [confirmed, setConfirmed] = useState(!launcher.current.confirming)
  const [session, setSession] = useState<LoginSession | undefined>()
  const [startError, setStartError] = useState<string | undefined>()
  const [switchState, setSwitchState] = useState<'closing' | 'failed' | undefined>()
  const switchRequested = useRef(false)
  useEffect(() => {
    const l = launcher.current
    let live = true
    void l.begin()?.then(x => { if (live) setSession(x) }, (err: unknown) => { if (live) setStartError(err instanceof Error ? err.message : String(err)) })
    return () => { live = false }
  }, [confirmed])
  // 弹窗卸载（关闭、切走）即结束登录进程（FR-007）；React 严格模式的卸载—重挂换一个新闸，已过的确认沿用
  useEffect(() => () => {
    const passed = !launcher.current.confirming
    switchRequested.current = false
    launcher.current.cancel()
    launcher.current = createLoginLauncher<LoginSession>(passed ? undefined : e.auth, startOnce, signsOut)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- 只在卸载时执行
  const source = session?.state ?? NO_SESSION
  const phase = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const finished = phase.kind === 'done' || phase.kind === 'failed' || startError !== undefined || switchState === 'failed'
  const useTerminal = async (): Promise<void> => {
    if (switchRequested.current) return
    switchRequested.current = true
    setSwitchState('closing')
    try {
      await launcher.current.cancel()
    } catch {
      if (switchRequested.current) setSwitchState('failed')
      return
    }
    if (switchRequested.current) onUseTerminal()
  }
  const dismiss = (): void => {
    switchRequested.current = false
    launcher.current.cancel()
    onClose()
  }
  return (
    <div className="rt-login-backdrop">
      <div className="rt-login-dialog" role="dialog" aria-modal="true" aria-label={`登录 ${e.displayName}`} data-login-dialog={e.executorId}>
        <strong>登录 {e.displayName}</strong>
        <small className="rt-why">主机：{hostname}</small>
        {switchState === 'closing'
          ? <p role="status">{LOGIN_DIALOG_COPY.closingTerminal}</p>
          : switchState === 'failed'
          ? <p className="rt-note warn" role="alert">{LOGIN_DIALOG_COPY.closeTerminalFailed}</p>
          : !confirmed
          ? <p className="rt-note warn" data-login-relogin-confirm="">{LOGIN_DIALOG_COPY.relogin}</p>
          : startError === undefined
          ? <Body phase={phase} session={session} executorId={e.executorId} />
          : <p className="rt-note warn" role="alert" data-login-result="failed" data-case="terminal-failed">{degradeReasonOf('terminal-failed', startError)}</p>}
        <p className="rt-login-acts">
          {!confirmed && switchState === undefined && <button type="button" data-login-relogin-go={e.executorId} onClick={() => { launcher.current.confirm(); setConfirmed(true) }}>{LOGIN_DIALOG_COPY.reloginGo}</button>}
          <button type="button" data-login-use-terminal={e.executorId} disabled={switchState !== undefined} onClick={() => { void useTerminal() }}>{LOGIN_DIALOG_COPY.useTerminal}</button>
          <button type="button" data-login-cancel={e.executorId} onClick={dismiss}>{finished ? LOGIN_DIALOG_COPY.close : LOGIN_DIALOG_COPY.cancel}</button>
        </p>
      </div>
    </div>
  )
}
