/**
 * F053 T011（`FR-006`、`IR-003`、`UX-003`）—— 独立会话头的所属项目行与转成任务确认里的项目说明。
 *
 * 项目取会话列表行的 `projectId / projectTitle`（与左栏同一来源，F053-DOC-004）；只读、可跳项目面，没有更换入口
 * （独立会话随首条消息建好、立即派工，建好后不能改项目）。有项目时会话头不显示工作目录行（成员在项目主目录里）。
 * @module @qiaozhi/orkest-core-ui/client/views/threads/room-project-line
 */
import { projectFocus, surfaceState } from '../../surface-state.ts'
import { T } from '../styles.ts'
import { ROOM_PROJECT_COPY } from './room-project-model.ts'
import type { RoomProjectModel } from './room-project-model.ts'

export function RoomProjectLine({ model }: { model: RoomProjectModel }) {
  const { projectId } = model
  return (
    <span data-room-project={projectId}>
      {ROOM_PROJECT_COPY.label} ·{' '}
      <button type="button" data-room-project-link={projectId} onClick={() => { projectFocus.set({ projectId }); surfaceState.set('projects') }}
        style={{ padding: 0, border: 'none', background: 'transparent', color: T.link, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>{model.title}</button>
    </span>
  )
}
