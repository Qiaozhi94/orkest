/**
 * F044 T005 —— web 对照夹具的输入数据：一份 `TaskListRow`、一份 `RoomListRow` 与一份 dsh 会话目录（假数据，固定时刻）。
 * 行是完整的契约类型（orkest-go 用同一个 DTO 解码它们，`mobile-contract-web.test.ts` 按 schema 校验）。
 */
import type { RoomListRow, TaskListRow } from '@qiaozhi/orkest-core-service/types'

/** 夹具的「现在」：2026-09-23T10:00:00Z（Asia/Shanghai 18:00）。web 实现里缺省取 `Date.now()` 的地方同样钉在它上面。 */
export const NOW = Date.UTC(2026, 8, 23, 10, 0, 0)
export const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString()

const task = (taskId: string, over: Partial<TaskListRow>): TaskListRow => ({
  taskId, key: `ATL-${taskId.slice(-2)}`, title: `任务 ${taskId}`, goal: `目标 ${taskId}`, roomId: `rom_${taskId}`, status: 'not_dispatched', lifecycle: 'open',
  pinned: false, starred: false, needsAttention: false, attentionCount: 0, createdAt: iso(600), lastActivityAt: iso(60), ...over,
})

/** 置顶 / 两个项目 / 未归属 / 已归档；创建时间与最近更新的先后故意不同，两种排序结果不一样。 */
export const TASK_ROWS: readonly TaskListRow[] = [
  task('tsk_01', { title: '置顶的发布清单', pinned: true, status: 'waiting_approval', needsAttention: true, attentionCount: 2, createdAt: iso(3000), lastActivityAt: iso(5) }),
  task('tsk_02', { title: 'Alpha 缓存层', projectId: 'prj_alpha', projectTitle: 'Alpha', status: 'running', createdAt: iso(2000), lastActivityAt: iso(2) }),
  task('tsk_03', { title: 'Alpha 文档', projectId: 'prj_alpha', projectTitle: 'Alpha', status: 'completed', createdAt: iso(100), lastActivityAt: iso(300) }),
  task('tsk_04', { title: 'Beta 迁移', projectId: 'prj_beta', projectTitle: 'Beta', status: 'failed', createdAt: iso(50), lastActivityAt: iso(30) }),
  task('tsk_05', { title: '未归属的调研', status: 'waiting_input', createdAt: iso(10), lastActivityAt: iso(120) }),
  task('tsk_06', { title: '同时刻 A', createdAt: iso(400), lastActivityAt: iso(200) }),
  task('tsk_07', { title: '同时刻 B', createdAt: iso(400), lastActivityAt: iso(200) }),
  task('tsk_08', { title: '已归档的旧任务', lifecycle: 'archived', createdAt: iso(9000), lastActivityAt: iso(4000) }),
  task('tsk_09', { title: '已归档的项目任务', lifecycle: 'archived', projectId: 'prj_alpha', projectTitle: 'Alpha', createdAt: iso(8000), lastActivityAt: iso(3000) }),
  task('tsk_10', { title: '已关闭的任务', lifecycle: 'closed', status: 'completed', createdAt: iso(700), lastActivityAt: iso(90) }),
]

const room = (roomId: string, over: Partial<RoomListRow>): RoomListRow => ({
  roomId, title: `会话 ${roomId}`, state: 'active', createdAt: iso(500), lastActivityAt: iso(50), inFlight: false, pinned: false, ...over,
})

const CODEX = { comboRef: 'codex//gpt-5-codex/medium', label: 'Codex · gpt-5-codex · medium' }

/** 独立会话（置顶 / 进行中 / 已结束 / 已归档 / 缺创建时间）与任务里的会话（两个项目 / 未归属 / 任务已关闭 / 任务已归档 / 两者都归档）。 */
export const ROOM_ROWS: readonly RoomListRow[] = [
  room('rom_s1', { title: '置顶的独立会话', pinned: true, lastCombo: CODEX, createdAt: iso(900), lastActivityAt: iso(1) }),
  room('rom_s2', { title: '进行中的独立会话', inFlight: true, lastCombo: CODEX, createdAt: iso(20), lastActivityAt: iso(3) }),
  room('rom_s3', { title: '已结束的独立会话', state: 'ended', endReason: 'user', createdAt: iso(300), lastActivityAt: iso(180) }),
  room('rom_s4', { title: '已归档的独立会话', state: 'ended', endReason: 'user', archivedAt: iso(100), createdAt: iso(2000), lastActivityAt: iso(1500) }),
  room('rom_s5', { title: '缺创建时间的旧会话', createdAt: '', lastActivityAt: iso(2880) }),
  room('rom_t1', { title: 'Alpha 主会话', taskId: 'tsk_02', taskTitle: 'Alpha 缓存层', taskLifecycle: 'open', projectId: 'prj_alpha', projectTitle: 'Alpha', lastCombo: CODEX, createdAt: iso(2000), lastActivityAt: iso(2) }),
  room('rom_t2', { title: 'Beta 主会话', taskId: 'tsk_04', taskTitle: 'Beta 迁移', taskLifecycle: 'open', projectId: 'prj_beta', projectTitle: 'Beta', createdAt: iso(50), lastActivityAt: iso(30) }),
  room('rom_t3', { title: '未归属任务的会话', taskId: 'tsk_05', taskTitle: '未归属的调研', taskLifecycle: 'open', pinned: true, createdAt: iso(10), lastActivityAt: iso(120) }),
  room('rom_t4', { title: '已关闭任务的会话', taskId: 'tsk_10', taskTitle: '已关闭的任务', taskLifecycle: 'closed', state: 'ended', endReason: 'task_lifecycle', createdAt: iso(700), lastActivityAt: iso(90) }),
  room('rom_t5', { title: '任务已归档的会话', taskId: 'tsk_08', taskTitle: '已归档的旧任务', taskLifecycle: 'archived', state: 'ended', endReason: 'task_lifecycle', createdAt: iso(9000), lastActivityAt: iso(4000) }),
  room('rom_t6', { title: '会话与任务都归档', taskId: 'tsk_09', taskTitle: '已归档的项目任务', taskLifecycle: 'archived', state: 'ended', endReason: 'user', archivedAt: iso(3500), projectId: 'prj_alpha', projectTitle: 'Alpha', createdAt: iso(8000), lastActivityAt: iso(3000) }),
]

const summary = (id: string, minutesAgo: number, over: Record<string, unknown> = {}) => ({ id, displayTitle: `dsh 会话 ${id}`, running: false, blank: false, updatedAt: NOW - minutesAgo * 60_000, ...over })

/**
 * dsh 会话目录（`session/list` 的最小面）：普通 / 运行中 / 成员会话 / 子代理 / 空白 / 已归档 / 置顶 / 清单请求之后才出现的会话。
 * `ses_member` 在成员清单里；`n_late` 不在清单请求那一刻的目录里（`covered` 不含它）。
 */
export const NATIVE_LIST = {
  phase: 'ready',
  ids: ['n_plain', 'n_running', 'ses_member', 'n_sub', 'n_blank', 'n_archived', 'n_pinned', 'n_late', 'n_win'],
  byId: {
    n_plain: summary('n_plain', 40, { cwd: '/fixture/projects/alpha/' }),
    n_running: summary('n_running', 4, { running: true, displayTitle: '查依赖冲突', cwd: '/fixture/projects/beta' }),
    ses_member: summary('ses_member', 1),
    n_sub: summary('n_sub', 2, { origin: 'subagent' }),
    n_blank: summary('n_blank', 6, { blank: true }),
    n_archived: summary('n_archived', 600, { cwd: '/fixture/projects/old' }),
    n_pinned: summary('n_pinned', 900),
    n_late: summary('n_late', 0),
    n_win: summary('n_win', 70, { cwd: 'C:\\fixture\\repo' }),
  },
}

export const NATIVE_WORKSPACES = {
  items: [{ workspaceId: 'w_alpha', path: '/fixture/projects/alpha', sessionIds: ['n_plain', 'n_running'], updatedAt: iso(40) }],
  archivedSessionIds: ['n_archived'],
  pinnedSessionIds: ['n_pinned'],
}

/** 成员会话清单的 JSON 写法（`Set` 写成数组）：就绪且覆盖到请求那一刻的目录 / 读取中 / 读取失败。 */
export const MEMBER_READY = { state: 'ready', ids: ['ses_member'], covered: NATIVE_LIST.ids.filter(id => id !== 'n_late') } as const
export const MEMBER_LOADING = { state: 'unknown' } as const
export const MEMBER_FAILED = { state: 'unknown', reason: 'Core 未就绪' } as const

/** 原生会话创建时间（ms）：只给一部分，缺的在「创建时间」排序里排末尾。 */
export const NATIVE_CREATED_AT: Readonly<Record<string, number>> = { n_plain: NOW - 5000 * 60_000, n_running: NOW - 10 * 60_000 }

/**
 * F044 T046：主机终端专用工作区判定（`host-terminal-workspace.ts`）用的小目录。专用工作区 = `<HOST_PROFILE_DIR>/orkest/host-terminal`。
 * `h_ws` 在专用工作区里（工作区路径末尾带 `/`，cwd 也在那）；`h_blank` 是专用工作区里的空白会话；`h_moved` 在专用工作区里、cwd 却在别处；
 * `h_cwd` 已归档、不在任何工作区，cwd 在专用工作区；`h_prefix` 的 cwd 只是前缀相同（`host-terminal-x`）；`n_plain` 是普通工作区的会话。
 */
export const HOST_PROFILE_DIR = '/fixture/dsh-home/profiles/orkest'
const HOST_TERMINAL_DIR = `${HOST_PROFILE_DIR}/orkest/host-terminal`
export const HOST_LIST = {
  phase: 'ready',
  ids: ['h_ws', 'h_blank', 'h_moved', 'h_cwd', 'h_prefix', 'n_plain'],
  byId: {
    h_ws: summary('h_ws', 3, { displayTitle: '终端里登录 codex', cwd: HOST_TERMINAL_DIR }),
    h_blank: summary('h_blank', 4, { blank: true, cwd: HOST_TERMINAL_DIR }),
    h_moved: summary('h_moved', 5, { cwd: '/fixture/projects/alpha' }),
    h_cwd: summary('h_cwd', 6, { cwd: `${HOST_TERMINAL_DIR}/` }),
    h_prefix: summary('h_prefix', 7, { cwd: `${HOST_TERMINAL_DIR}-x` }),
    n_plain: summary('n_plain', 40, { cwd: '/fixture/projects/alpha/' }),
  },
}
export const HOST_WORKSPACES = {
  items: [
    { workspaceId: 'w_host', path: `${HOST_TERMINAL_DIR}/`, sessionIds: ['h_ws', 'h_blank', 'h_moved'], updatedAt: iso(3) },
    { workspaceId: 'w_alpha', path: '/fixture/projects/alpha', sessionIds: ['n_plain'], updatedAt: iso(40) },
  ],
  archivedSessionIds: ['h_cwd'],
  pinnedSessionIds: [],
}
