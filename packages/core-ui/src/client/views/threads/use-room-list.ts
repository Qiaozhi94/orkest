/**
 * F038（CODE-027）—— 会话列表推送流的**唯一订阅点**：工作台根部订阅一次，会话面左栏与全局搜索共用同一份状态
 * （此前各开一条 `watchRoomList` 流，会话面上同时两条）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/use-room-list
 */
import { useMemo, useEffect, useSyncExternalStore } from 'react'

import type { CoreApi } from '../../data/api.ts'

import { createRoomListSource } from './room-list.ts'
import type { RoomListState } from './room-list.ts'

const LOADING: RoomListState = { status: 'loading' }
const noSubscribe = (): (() => void) => () => {}
const loading = (): RoomListState => LOADING

/** @param api - 未连接时为 undefined（状态恒为 loading，不开流）。 */
export function useRoomList(api: CoreApi | undefined): RoomListState {
  const source = useMemo(() => (api === undefined ? undefined : createRoomListSource(() => api.watchRoomList())), [api])
  useEffect(() => () => { source?.dispose() }, [source])
  return useSyncExternalStore(source?.subscribe ?? noSubscribe, source?.get ?? loading)
}
