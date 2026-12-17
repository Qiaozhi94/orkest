/**
 * F044 T005 —— web 对照夹具：用 web 模型与格式化函数的**真实实现**跑一组输入，导出 `{name, input, output}`。
 * 输入里的 `Set`（成员会话清单的 `ids` / `covered`）写成字符串数组，调用前在这里转回 `Set`；`now` 是毫秒时间戳。
 * 覆盖 spec AC-018（任务面 / 会话面分节、排序、归档原因、计数、搜索）、AC-020（dsh 会话判定；F046 专用工作区判定见 `hostTerminalFixture`，T046）、
 * AC-021 / UX-006（额度、耗时、相对时间）、AC-022（行菜单、行控件、恢复计划）。
 */
import { agoText, elapsedText, quotaOf } from '../src/client/copy.ts'
import { taskRailModel } from '../src/client/views/rail/task-rail-model.ts'
import { threadRailModel } from '../src/client/views/rail/thread-rail-model.ts'
import type { ThreadRailInput, ThreadRailRow } from '../src/client/views/rail/thread-rail-model.ts'
import { roomCountsOf } from '../src/client/views/threads/threads-model.ts'
import { nativeOpenable, nativeRowsOf, nativeSearchRowsOf } from '../src/client/views/threads/native-model.ts'
import { hostTerminalPathOf, isHostTerminalSession } from '../src/client/host-terminal-workspace.ts'
import type { MemberIds, NativeSessionList, NativeWorkspaceSnapshot } from '../src/client/views/threads/native-model.ts'
import { nativeNoticeOf, restorePlanOf, rowControlsOf } from '../src/client/views/threads/surface-model.ts'
import { rowMenuOf } from '../src/client/views/task/row-menu-model.ts'
import { pinnedToggleOf } from '../src/client/views/rail/task-rail-model.ts'
import type { ExecutorStatus } from '@qiaozhi/orkest-core-service/types'

import { HOST_LIST, HOST_PROFILE_DIR, HOST_WORKSPACES, MEMBER_FAILED, MEMBER_LOADING, MEMBER_READY, NATIVE_CREATED_AT, NATIVE_LIST, NATIVE_WORKSPACES, NOW, ROOM_ROWS, TASK_ROWS, iso } from './mobile-contract-web-rows.ts'

export interface WebCase { readonly name: string; readonly input: unknown; readonly output: unknown }
export interface WebFixture { readonly model: string; readonly source: string; readonly cases: readonly WebCase[] }

type MemberJson = { readonly state: 'unknown'; readonly reason?: string } | { readonly state: 'ready'; readonly ids: readonly string[]; readonly covered?: readonly string[] }
const memberOf = (m: MemberJson): MemberIds => (m.state === 'ready'
  ? { state: 'ready', ids: new Set(m.ids), ...(m.covered === undefined ? {} : { covered: new Set(m.covered) }) }
  : m)
const list = NATIVE_LIST as unknown as NativeSessionList
const workspaces = NATIVE_WORKSPACES as NativeWorkspaceSnapshot
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v)) as unknown

export function taskRailFixture(): WebFixture {
  const run = (name: string, rows: typeof TASK_ROWS, view: { sort: 'updated' | 'created'; archived: boolean }): WebCase => ({ name, input: { rows, view }, output: json(taskRailModel(rows, view)) })
  const plain = TASK_ROWS.filter(r => r.projectId === undefined)
  return {
    model: 'taskRailModel(rows, view)', source: 'packages/core-ui/src/client/views/rail/task-rail-model.ts',
    cases: [
      run('正常视图·最近更新：置顶 → 按项目（分节内最近活动倒序）→ 未归属项目；不含已归档', TASK_ROWS, { sort: 'updated', archived: false }),
      run('正常视图·创建时间：同一份行按创建时间倒序，同值按 taskId', TASK_ROWS, { sort: 'created', archived: false }),
      run('没有项目：只有「置顶 / 任务」两节', plain, { sort: 'updated', archived: false }),
      run('归档视图：只列已归档，标题带计数', TASK_ROWS, { sort: 'updated', archived: true }),
      run('归档视图·空', plain.filter(r => r.lifecycle !== 'archived'), { sort: 'created', archived: true }),
      run('正常视图·空：两节的空态文案', [], { sort: 'updated', archived: false }),
    ],
  }
}

type ThreadJson = Omit<ThreadRailInput, 'member'> & { readonly member: MemberJson }
function threadCase(name: string, input: ThreadJson): WebCase {
  const model = threadRailModel({ ...input, member: memberOf(input.member) })
  return { name, input, output: json({ model, counts: roomCountsOf(input.rooms) }) }
}

export function threadRailFixture(): WebFixture {
  const base = { rooms: ROOM_ROWS, list, workspaces, member: MEMBER_READY, nativeCreatedAt: NATIVE_CREATED_AT } as const
  const view = (over: Partial<ThreadRailInput['view']> = {}) => ({ sort: 'updated' as const, archived: false, now: NOW, ...over })
  return {
    model: 'threadRailModel(input) + roomCountsOf(input.rooms)', source: 'packages/core-ui/src/client/views/rail/thread-rail-model.ts',
    cases: [
      threadCase('独立·最近更新：Orkest 独立会话与 dsh 会话混排，置顶常驻（含 dsh 的 pinnedSessionIds），成员 / 子代理 / 空白 / 已归档 / 清单后新出现的不列', { ...base, category: 'solo', view: view() }),
      threadCase('独立·创建时间：缺创建时间的（Orkest 空串、dsh 未取到）排末尾', { ...base, category: 'solo', view: view({ sort: 'created' }) }),
      threadCase('独立·选中空白 dsh 会话时它也列出', { ...base, category: 'solo', view: view({ selectedId: 'n_blank' }) }),
      threadCase('任务：按项目分节 → 未归属项目；任务已归档的会话不列', { ...base, category: 'task', view: view() }),
      threadCase('任务·创建时间', { ...base, category: 'task', view: view({ sort: 'created' }) }),
      threadCase('本机搜索：标题包含「会话」，不含已归档', { ...base, category: 'solo', view: view({ query: '会话' }) }),
      threadCase('归档视图·独立：会话自身归档（room）与 dsh 归档（native）', { ...base, category: 'solo', view: view({ archived: true }) }),
      threadCase('归档视图·任务：所属任务归档（task）与两者都归档（both）', { ...base, category: 'task', view: view({ archived: true }) }),
      threadCase('成员清单读取中：一个 dsh 会话都不列', { ...base, member: MEMBER_LOADING, category: 'solo', view: view() }),
      threadCase('成员清单读取失败：一个 dsh 会话都不列', { ...base, member: MEMBER_FAILED, category: 'solo', view: view() }),
      // F053 FR-005 / T014：独立会话带项目（rom_s2 → Alpha、rom_s5 → 项目记录读不到）——与任务档同一套分节，dsh 会话与无项目会话归「未归属项目」。
      threadCase('独立·按项目分节：置顶 → 项目分节 → 未归属项目（含 dsh 会话），项目名读不到写「未知项目」', {
        ...base, category: 'solo', view: view(),
        rooms: ROOM_ROWS.map(r => (r.roomId === 'rom_s2' ? { ...r, projectId: 'prj_alpha', projectTitle: 'Alpha' } : r.roomId === 'rom_s5' ? { ...r, projectId: 'prj_gone' } : r)),
      }),
    ],
  }
}

export function nativeFixture(): WebFixture {
  const openable = (id: string, member: MemberJson, origin?: 'subagent'): WebCase => ({ name: `nativeOpenable ${id}`, input: { fn: 'nativeOpenable', id, member, ...(origin === undefined ? {} : { origin }) }, output: nativeOpenable(id, memberOf(member), origin) })
  const rows = (name: string, member: MemberJson, opts: { archived: boolean; selectedId?: string; query?: string }): WebCase =>
    ({ name, input: { fn: 'nativeRowsOf', list, workspaces, member, opts }, output: json(nativeRowsOf(list, workspaces, memberOf(member), opts)) })
  const notice = (name: string, input: { category: 'solo' | 'task'; sessionsPresent: boolean; member: MemberJson }): WebCase =>
    ({ name, input: { fn: 'nativeNoticeOf', ...input }, output: json(nativeNoticeOf({ ...input, member: memberOf(input.member) }) ?? null) })
  return {
    model: 'nativeOpenable / nativeRowsOf / nativeSearchRowsOf（native-model.ts）+ nativeNoticeOf（surface-model.ts）', source: 'packages/core-ui/src/client/views/threads/native-model.ts',
    cases: [
      openable('n_plain', MEMBER_READY), openable('ses_member', MEMBER_READY), openable('n_sub', MEMBER_READY, 'subagent'), openable('n_late', MEMBER_READY),
      openable('n_plain', { state: 'ready', ids: ['ses_member'] }), openable('n_plain', MEMBER_LOADING), openable('n_plain', MEMBER_FAILED),
      rows('nativeRowsOf：默认不含已归档，按最近更新倒序，副行是 dsh · 工作目录末段', MEMBER_READY, { archived: false }),
      rows('nativeRowsOf：archived = true 把已归档的加回并标记', MEMBER_READY, { archived: true }),
      rows('nativeRowsOf：空白会话只在选中时列出', MEMBER_READY, { archived: false, selectedId: 'n_blank' }),
      rows('nativeRowsOf：标题搜索（不区分大小写、去首尾空白）', MEMBER_READY, { archived: false, query: '  依赖 ' }),
      rows('nativeRowsOf：清单未覆盖缺省时按全覆盖（n_late 照列）', { state: 'ready', ids: ['ses_member'] }, { archived: false }),
      rows('nativeRowsOf：清单读取中一个都不列', MEMBER_LOADING, { archived: false }),
      { name: 'nativeSearchRowsOf：与默认视图同一判定，不含已归档', input: { fn: 'nativeSearchRowsOf', list, workspaces, member: MEMBER_READY }, output: json(nativeSearchRowsOf(list, workspaces, memberOf(MEMBER_READY))) },
      { name: 'nativeRowsOf：目录还没到（list 缺省）', input: { fn: 'nativeRowsOf', member: MEMBER_READY, opts: { archived: false } }, output: json(nativeRowsOf(undefined, undefined, memberOf(MEMBER_READY), { archived: false })) },
      notice('nativeNoticeOf：dsh 会话服务缺席', { category: 'solo', sessionsPresent: false, member: MEMBER_READY }),
      notice('nativeNoticeOf：清单读取中', { category: 'solo', sessionsPresent: true, member: MEMBER_LOADING }),
      notice('nativeNoticeOf：清单读取失败（带原因）', { category: 'solo', sessionsPresent: true, member: MEMBER_FAILED }),
      notice('nativeNoticeOf：清单就绪不出说明（null）', { category: 'solo', sessionsPresent: true, member: MEMBER_READY }),
      notice('nativeNoticeOf：任务档不出说明（null）', { category: 'task', sessionsPresent: false, member: MEMBER_LOADING }),
    ],
  }
}

/**
 * F044 T046（spec AC-020、Q-029；F046 FR-006 / T007）——主机终端专用工作区判定：`<profileDir>/orkest/host-terminal` 里的 dsh 会话不进会话面列表与搜索。
 * 输入用自己的一份小目录（`HOST_LIST` / `HOST_WORKSPACES`），不动 native-model.json 的输入；成员清单不带 `covered`（全覆盖），专用工作区之外的判定照旧。
 * 点名两例：`profileDir` 缺省（Core 没报）恒为 false、一个都不排除；工作区基线未到（`workspaces` 缺省）时只按会话的 `cwd` 判。
 */
export function hostTerminalFixture(): WebFixture {
  const hList = HOST_LIST as unknown as NativeSessionList
  const hWorkspaces = HOST_WORKSPACES as NativeWorkspaceSnapshot
  const member: MemberJson = { state: 'ready', ids: ['ses_member'] }
  const path = (profileDir: string): WebCase => ({ name: `hostTerminalPathOf ${profileDir}`, input: { fn: 'hostTerminalPathOf', profileDir }, output: hostTerminalPathOf(profileDir) })
  const judge = (name: string, id: string, opts: { baseline: boolean; profileDir?: string }): WebCase => ({
    name: `isHostTerminalSession ${id}：${name}`,
    input: { fn: 'isHostTerminalSession', id, list: hList, workspaces: opts.baseline ? hWorkspaces : null, profileDir: opts.profileDir ?? null },
    output: isHostTerminalSession(id, opts.baseline ? hWorkspaces : undefined, hList, opts.profileDir),
  })
  const rows = (name: string, opts: { baseline: boolean; archived: boolean; profileDir?: string }): WebCase => {
    const o = { archived: opts.archived, ...(opts.profileDir === undefined ? {} : { profileDir: opts.profileDir }) }
    return { name, input: { fn: 'nativeRowsOf', list: hList, workspaces: opts.baseline ? hWorkspaces : null, member, opts: o }, output: json(nativeRowsOf(hList, opts.baseline ? hWorkspaces : undefined, memberOf(member), o)) }
  }
  const P = HOST_PROFILE_DIR
  return {
    model: 'hostTerminalPathOf / isHostTerminalSession（host-terminal-workspace.ts）+ 带 profileDir 的 nativeRowsOf / nativeSearchRowsOf / threadRailModel', source: 'packages/core-ui/src/client/host-terminal-workspace.ts',
    cases: [
      path(P), path(`${P}/`), path(`${P}//`),
      judge('所在工作区就是专用工作区（工作区路径末尾带 /）', 'h_ws', { baseline: true, profileDir: P }),
      judge('所在工作区是专用工作区、cwd 却在别处——以工作区为准', 'h_moved', { baseline: true, profileDir: P }),
      judge('不在任何工作区（已归档）时按 cwd', 'h_cwd', { baseline: true, profileDir: P }),
      judge('路径只是前缀相同（host-terminal-x）不算', 'h_prefix', { baseline: true, profileDir: P }),
      judge('普通工作区的会话', 'n_plain', { baseline: true, profileDir: P }),
      judge('profileDir 末尾带 / 也一样', 'h_ws', { baseline: true, profileDir: `${P}/` }),
      judge('profileDir 缺省（Core 没报）恒为 false', 'h_ws', { baseline: true }),
      judge('profileDir 缺省时按 cwd 也不算', 'h_cwd', { baseline: true }),
      judge('工作区基线未到：只按 cwd 判（cwd 在专用工作区）', 'h_ws', { baseline: false, profileDir: P }),
      judge('工作区基线未到：所在工作区信息没有，cwd 在别处即 false', 'h_moved', { baseline: false, profileDir: P }),
      rows('nativeRowsOf 带 profileDir：专用工作区的会话不列（空白与否都不列），其余照旧', { baseline: true, archived: false, profileDir: P }),
      rows('nativeRowsOf 带 profileDir、归档视图：已归档的专用工作区会话也不列', { baseline: true, archived: true, profileDir: P }),
      rows('nativeRowsOf profileDir 缺省：一个都不排除', { baseline: true, archived: false }),
      rows('nativeRowsOf 工作区基线未到：只按 cwd 排除', { baseline: false, archived: false, profileDir: P }),
      { name: 'nativeSearchRowsOf 带 profileDir：搜索同一判定', input: { fn: 'nativeSearchRowsOf', list: hList, workspaces: hWorkspaces, member, profileDir: P }, output: json(nativeSearchRowsOf(hList, hWorkspaces, memberOf(member), P)) },
      threadCase('threadRailModel 带 profileDir：独立档不列专用工作区会话', {
        rooms: [], list: hList, workspaces: hWorkspaces, member, nativeCreatedAt: {}, category: 'solo', profileDir: P, view: { sort: 'updated', archived: false, now: NOW },
      }),
    ],
  }
}

export function rowMenuFixture(): WebFixture {
  const thread = (over: Partial<ThreadRailRow>): ThreadRailRow => ({ key: 'rom_s1', kind: 'orkest', title: '会话', subtitle: '—', pinned: false, archived: false, lastActivityAt: iso(1), ...over })
  const rooms = ROOM_ROWS.map(r => ({ roomId: r.roomId, ...(r.taskId === undefined ? {} : { taskId: r.taskId }) }))
  const menu = (row: typeof TASK_ROWS[number]): WebCase => ({ name: `rowMenuOf ${row.title}`, input: { fn: 'rowMenuOf', row }, output: json(rowMenuOf(row)) })
  const controls = (name: string, row: ThreadRailRow, nativePin: boolean): WebCase => ({ name: `rowControlsOf ${name}`, input: { fn: 'rowControlsOf', row, caps: { nativePin } }, output: json(rowControlsOf(row, { nativePin })) })
  const plan = (name: string, row: ThreadRailRow): WebCase => ({ name: `restorePlanOf ${name}`, input: { fn: 'restorePlanOf', row, rooms }, output: json(restorePlanOf(row, rooms)) })
  return {
    model: 'rowMenuOf / pinnedToggleOf（task 行菜单）+ rowControlsOf / restorePlanOf（会话行）', source: 'packages/core-ui/src/client/views/task/row-menu-model.ts',
    cases: [
      menu(TASK_ROWS[0]!), menu(TASK_ROWS[1]!), menu(TASK_ROWS[7]!), menu(TASK_ROWS[9]!),
      ...[true, false].map(pinned => ({ name: `pinnedToggleOf pinned=${String(pinned)}`, input: { fn: 'pinnedToggleOf', row: { pinned } }, output: json(pinnedToggleOf({ pinned })) })),
      controls('Orkest 进行中', thread({}), true), controls('Orkest 已结束（可归档）', thread({ ended: true }), true), controls('Orkest 已结束且置顶', thread({ ended: true, pinned: true }), false),
      controls('dsh 会话·有置顶能力', thread({ key: 'n_plain', kind: 'native' }), true), controls('dsh 会话·无置顶能力（置灰）', thread({ key: 'n_plain', kind: 'native' }), false),
      ...(['room', 'task', 'both', 'native'] as const).map(reason => controls(`归档视图 ${reason}`, thread({ archived: true, archiveReason: reason }), true)),
      plan('native', thread({ key: 'n_archived', kind: 'native', archived: true, archiveReason: 'native' })),
      plan('room', thread({ key: 'rom_s4', archived: true, archiveReason: 'room' })),
      plan('task（确认后 restoreTask）', thread({ key: 'rom_t5', archived: true, archiveReason: 'task' })),
      plan('both（先恢复所属任务）', thread({ key: 'rom_t6', archived: true, archiveReason: 'both' })),
      plan('task 但找不到所属任务', thread({ key: 'rom_s4', archived: true, archiveReason: 'task' })),
      plan('不在归档视图', thread({})),
    ],
  }
}

const executor = (over: Partial<ExecutorStatus>): ExecutorStatus => ({ executorId: 'codex', displayName: 'Codex', online: true, capabilities: {}, capabilityReasons: {}, ...over })
const H = 3_600_000

export function formatFixture(): WebFixture {
  const quota = (name: string, ex: ExecutorStatus | undefined): WebCase => ({ name: `quotaOf ${name}`, input: { fn: 'quotaOf', executor: ex ?? null, now: NOW }, output: json(quotaOf(ex, NOW)) })
  const elapsed = (ms: number): WebCase => ({ name: `elapsedText ${ms}`, input: { fn: 'elapsedText', ms }, output: elapsedText(ms) })
  const ago = (name: string, at: string): WebCase => ({ name: `agoText ${name}`, input: { fn: 'agoText', iso: at, now: NOW }, output: agoText(at, NOW) })
  return {
    model: 'quotaOf / elapsedText / agoText（copy.ts，spec UX-006）', source: 'packages/core-ui/src/client/copy.ts',
    cases: [
      quota('执行器未加载（executor = null）', undefined),
      quota('离线 · 原因', executor({ online: false, reason: '未登录' })),
      quota('状态未知（探测没结论）', executor({ online: false, stateUnknown: true, reason: '探测超时' })),
      quota('读不出（没有额度读数）', executor({})),
      quota('读不出（带原因）', executor({ rateLimitsNote: '额度接口返回 401' })),
      quota('可读但没有窗口（∞）', executor({ rateLimits: [] })),
      quota('当天重置 HH:MM', executor({ rateLimits: [{ label: 'five_hour', usedPercent: 42, resetsAt: NOW + 2 * H }] })),
      quota('跨天重置 M/D HH:MM + 打满（≥100）', executor({ rateLimits: [{ label: '5h', usedPercent: 12, resetsAt: NOW + 3 * H }, { label: 'weekly', usedPercent: 100, resetsAt: NOW + 50 * H }] })),
      quota('1D 窗口、缺已用与重置', executor({ rateLimits: [{ label: 'daily' }] })),
      quota('认不出的窗口名原样大写、分钟窗口', executor({ rateLimits: [{ label: '30min', usedPercent: 5 }, { label: 'burst', usedPercent: 101, resetsAt: NOW + 30 * 60_000 }] })),
      quota('观测窗口（撞限额时 CLI 报告的恢复时刻）', executor({ rateLimits: [{ label: '观测', usedPercent: 100, resetsAt: NOW + 1 * H }] })),
      quota('分组窗口（agy 多模型分组）', executor({ rateLimits: [{ label: 'Gemini · 5h', usedPercent: 14, resetsAt: NOW + 2 * H }, { label: 'Gemini · weekly(7d)', usedPercent: 16 }, { label: 'Claude/GPT · 5h', usedPercent: 0 }, { label: 'Claude/GPT · weekly(7d)', usedPercent: 3 }] })),
      ...[-5, 0, 499, 46_000, 59_499, 59_500, 63_000, 3_599_000, 3_720_000, 90_061_000].map(elapsed),
      ago('不到 45 秒：刚刚', iso(0.5)), ago('3 分钟前', iso(3)), ago('59 分钟前', iso(59)), ago('2 小时前', iso(120)),
      ago('23 小时前', iso(23 * 60)), ago('超过一天：M/D', iso(30 * 60)), ago('跨年：M/D', '2025-12-31T15:00:00.000Z'), ago('读不出的时刻：刚刚', 'not-a-date'),
    ],
  }
}
