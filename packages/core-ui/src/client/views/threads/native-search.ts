/**
 * F038（`FR-006` / #39）—— 全局搜索的原生会话数据：与会话面「独立」同一判定（`nativeSearchRowsOf`），清单未知则不含原生结果。
 * 从工作台根部抽出的 hook（SOP 文件行数上限）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/native-search
 */
import { useMemo, useSyncExternalStore } from 'react'

import type { CoreApi } from '../../data/api.ts'

import { nativeSearchRowsOf } from './native-model.ts'
import type { NativeSearchRow, NativeSessionList, NativeWorkspaceSnapshot } from './native-model.ts'
import { useMemberIds } from './member-ids.ts'
import { useProfileDir } from './profile-dir.ts'
import { gateMemberByProfileDir } from './member-gate.ts'
import type { NativeServices } from './native-services.ts'
import { sourceOf } from './threads-surface.tsx'

export type { NativeSearchRow } from './native-model.ts'

const emptyList = (): NativeSessionList | undefined => undefined
const emptyWorkspaces = (): NativeWorkspaceSnapshot | undefined => undefined

export function useNativeSearchRows(native: NativeServices, api: CoreApi | undefined): readonly NativeSearchRow[] {
  const listSource = useMemo(() => sourceOf(native.sessions?.list, emptyList), [native.sessions])
  const spaceSource = useMemo(() => sourceOf(native.workspaces?.list, emptyWorkspaces), [native.workspaces])
  const list = useSyncExternalStore(listSource.subscribe, listSource.get)
  const spaces = useSyncExternalStore(spaceSource.subscribe, spaceSource.get)
  const subscribeList = listSource.subscribe
  const currentIds = useMemo(() => () => listSource.get()?.ids ?? [], [listSource])
  const member = useMemberIds(api, subscribeList, currentIds)
  const profileDir = useProfileDir(api)
  return useMemo(() => nativeSearchRowsOf(list, spaces, gateMemberByProfileDir(member, profileDir), profileDir ?? undefined), [list, spaces, member, profileDir])
}
