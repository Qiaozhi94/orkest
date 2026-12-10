/**
 * F038（F011 `FR-012`）—— 会话面右侧的原生会话主区（`orkest.threads.native` 座位内嵌 dsh 对话）。
 * 从 `threads-surface.tsx` 抽出（SOP 文件行数上限）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-pane
 */
import { useEffect, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

import type { ArchiveKeeper } from '../../archive-keeper.ts'
import { muted, T } from '../styles.ts'
import { NATIVE_COPY } from './native-model.ts'
import { NATIVE_RETAIN_SOURCE } from './native-services.ts'
import type { NativeServices, NativeSessionRef } from './native-services.ts'
import { RenameTitle } from './rename-title.tsx'

export function NativePane({ sessionId, title, native, SessionProvider, renderNative, archiveKeeper }: {
  readonly sessionId: string
  readonly title: string
  readonly native: NativeServices
  readonly SessionProvider: ComponentType<{ session: NativeSessionRef; children: ReactNode }> | undefined
  readonly renderNative: (() => ReactNode) | undefined
  readonly archiveKeeper?: ArchiveKeeper
}) {
  const [held, setHeld] = useState<{ readonly ref: NativeSessionRef } | { readonly error: string } | undefined>()
  useEffect(() => {
    const sessions = native.sessions
    if (sessions === undefined) { setHeld({ error: NATIVE_COPY.servicesMissing }); return undefined }
    let ref: NativeSessionRef | undefined
    try { ref = sessions.retain(sessionId, { source: NATIVE_RETAIN_SOURCE }); setHeld({ ref }) } catch (e) { setHeld({ error: e instanceof Error ? e.message : String(e) }) }
    // BUG-20261005002 同族：释放推迟到本次提交之后，免得子树清理时碰到已释放的引用。
    return () => { const r = ref; setTimeout(() => { r?.release() }, 0) }
  }, [sessionId, native.sessions])
  return (
    <>
      <header data-native-head="" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: `1px solid ${T.border}` }}>
        <span style={{ flex: '1 1 0', minWidth: 0 }}>
          {native.sessions?.using === undefined
            ? <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
            : <RenameTitle title={title} attr="native" onRename={async next => {
              const result = await native.sessions?.using?.(sessionId, { source: NATIVE_RETAIN_SOURCE }, ref => ref.binding.session.rename(next))
              return result === undefined || result.ok ? undefined : (result.error?.message ?? '重命名失败')
            }} />}
        </span>
        {native.uiWorkspace !== undefined && <Button size="sm" variant="ghost" data-native-open-dsh="" onClick={() => { archiveKeeper?.cancel(); native.uiWorkspace?.openSession(sessionId) }}>{NATIVE_COPY.openInDsh}</Button>}
      </header>
      <div data-native-pane={sessionId} style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', overflow: 'hidden' }}>
        {held === undefined
          ? <span style={{ ...muted, padding: 12 }}>正在打开会话…</span>
          : 'error' in held
          ? <span data-native-state="error" role="alert" style={{ ...muted, padding: 12 }}>{held.error}</span>
          : SessionProvider === undefined || renderNative === undefined
          ? <span data-native-state="no-seat" style={{ ...muted, padding: 12 }}>当前 dsh 版本不支持在会话面内嵌 dsh 会话：请用「{NATIVE_COPY.openInDsh}」</span>
          : <SessionProvider session={held.ref}>{renderNative()}</SessionProvider>}
      </div>
    </>
  )
}
