/** F054: present a host-managed login attempt through the existing F046 dialog. */
import type { CoreApi } from '../../data/api.ts'
import type { LoginPhase, LoginSession } from '../../login-session.ts'

export async function startPrivateCodexLogin(api: CoreApi, executorId: string, changed: () => void): Promise<LoginSession> {
  const call = api.codexLogin
  if (call === undefined) throw new Error('Codex 登录服务不可用')
  const started = await call({ kind: 'begin', executorId })
  if (started.kind === 'failed') throw new Error(started.reason)
  if (started.kind === 'complete') {
    changed()
    return { state: { getSnapshot: () => COMPLETE, subscribe: () => () => undefined }, submitCode: () => 'not-waiting', cancel: () => undefined }
  }
  if (started.kind !== 'challenge') throw new Error('Codex 未返回设备码')
  let phase: LoginPhase = { kind: 'awaiting-user', url: started.verificationUrl, code: started.userCode, needsCode: false }
  const listeners = new Set<() => void>()
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = (value: LoginPhase): void => {
    phase = value
    for (const listener of listeners) listener()
  }
  const poll = async (): Promise<void> => {
    try {
      const reply = await call({ kind: 'status', executorId, attemptId: started.attemptId })
      if (cancelled) return
      if (reply.kind === 'pending') timer = setTimeout(() => { void poll() }, 600)
      else if (reply.kind === 'complete') { settle(COMPLETE); changed() }
      else settle({ kind: 'done', ok: false, reason: reply.kind === 'failed' ? reply.reason : '登录请求已失效' })
    } catch {
      if (!cancelled) settle({ kind: 'done', ok: false, reason: '无法读取 Codex 登录结果' })
    }
  }
  timer = setTimeout(() => { void poll() }, 600)
  return {
    state: { getSnapshot: () => phase, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } } },
    submitCode: () => 'not-waiting',
    cancel: () => {
      if (cancelled) return
      cancelled = true
      clearTimeout(timer)
      if (phase.kind !== 'done') void call({ kind: 'cancel', executorId, attemptId: started.attemptId }).catch(() => undefined)
    },
  }
}

const COMPLETE = { kind: 'done', ok: true } as const
