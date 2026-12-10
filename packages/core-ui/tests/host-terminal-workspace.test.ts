/**
 * F046 T904 [TEST]（`FR-006`、`AC-006`；兼作 T007 的 verify）—— 专用工作区路径规则与「是否主机终端会话」纯函数。
 * 验收轨，只依据 spec FR-006 与 design §2 / §4 的公开约定，不读 F046 产品实现。
 *
 * 被测接口（`packages/core-ui/src/client/host-terminal-workspace.ts`，实现轨照此实现）：
 * - `hostTerminalPathOf(profileDir: string): string` = `<profileDir>/orkest/host-terminal`。
 * - `isHostTerminalSession(sessionId, workspacesSnapshot, sessionsSnapshot, profileDir): boolean`（验收轨按 design §2 定的签名）：
 *   - `sessionId: string`；
 *   - `workspacesSnapshot: { readonly items: readonly { readonly workspaceId: string; readonly path: string; readonly sessionIds: readonly string[] }[] } | undefined`
 *     （dsh `workspaces.list` 快照的最小面，同 `native-model.ts` 的 `NativeWorkspaceSnapshot`）；
 *   - `sessionsSnapshot: { readonly byId: Readonly<Record<string, { readonly cwd?: string }>> } | undefined`
 *     （dsh `sessions.list` 的最小面，同 `NativeSessionList`；工作区快照里查不到归属时，按会话的 `cwd` 判定）；
 *   - `profileDir: string | undefined`（`coreFacts.profileDir`）。
 *   为真 ⇔ 该会话所属工作区的 `path`（或会话的 `cwd`）等于 `hostTerminalPathOf(profileDir)`；`profileDir` 缺失时恒为假
 *   （读不到 profile 目录就不会建专用工作区，FR-005）。
 *
 * 验收轨补充假设：路径比较前去掉末尾的 `/`（`/p/` 与 `/p` 同一目录），其余逐字相等（不做大小写折叠、不解析符号链接）；
 * 只认这一个目录，它的子目录与「名字相同、父目录不同」的目录都不算。
 *
 * 红灯期（2026-11-22）以 `todo` 挂红；转绿时去掉 `todo`，断言不改。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

interface WorkspaceRule {
  hostTerminalPathOf(profileDir: string): string
  isHostTerminalSession(
    sessionId: string,
    workspaces: { readonly items: readonly { readonly workspaceId: string; readonly path: string; readonly sessionIds: readonly string[] }[] } | undefined,
    sessions: { readonly byId: Readonly<Record<string, { readonly cwd?: string }>> } | undefined,
    profileDir: string | undefined,
  ): boolean
}

async function rule(): Promise<WorkspaceRule> {
  let mod: Record<string, unknown>
  try { mod = await import(new URL('../src/client/host-terminal-workspace.ts', import.meta.url).href) as Record<string, unknown> }
  catch (e) { return assert.fail(`host-terminal-workspace.ts 尚未提供（T007）：${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)}`) }
  for (const n of ['hostTerminalPathOf', 'isHostTerminalSession']) assert.equal(typeof mod[n], 'function', `host-terminal-workspace.ts 尚未导出 ${n}（T007）`)
  return mod as unknown as WorkspaceRule
}

const TODO = {}
const P = '/home/u/.dsh/profiles/orkest'
const DEDICATED = `${P}/orkest/host-terminal`
const ws = (items: readonly [string, string, readonly string[]][]) => ({ items: items.map(([workspaceId, path, sessionIds]) => ({ workspaceId, path, sessionIds })) })

test('hostTerminalPathOf：<profileDir>/orkest/host-terminal（与 F043 草稿目录同一层）；末尾 / 不重复', TODO, async () => {
  const r = await rule()
  assert.equal(r.hostTerminalPathOf(P), DEDICATED)
  assert.equal(r.hostTerminalPathOf(`${P}/`), DEDICATED)
  assert.equal(r.hostTerminalPathOf('/srv/dsh/profiles/日用 profile'), '/srv/dsh/profiles/日用 profile/orkest/host-terminal', '路径里的空格与非 ASCII 原样保留')
})

test('isHostTerminalSession：专用工作区里的会话（空白与否）为真；默认工作区与别的目录为假', TODO, async () => {
  const r = await rule()
  const snapshot = ws([['ws-h', DEDICATED, ['ses-blank', 'ses-talked']], ['ws-d', '/home/u/Documents/dsh', ['ses-user']], ['ws-p', '/home/u/proj', ['ses-proj']]])
  assert.equal(snapshot.items.length, 3, '前提：三个工作区')
  assert.equal(r.isHostTerminalSession('ses-blank', snapshot, undefined, P), true)
  assert.equal(r.isHostTerminalSession('ses-talked', snapshot, undefined, P), true, '发过消息的非空白会话同样排除（FR-006）')
  assert.equal(r.isHostTerminalSession('ses-user', snapshot, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-proj', snapshot, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-unknown', snapshot, undefined, P), false, '快照里没有的会话不算')
})

test('isHostTerminalSession：只认这一个目录——子目录、同名不同父目录、F043 草稿目录都不算；末尾 / 视同', TODO, async () => {
  const r = await rule()
  const snapshot = ws([
    ['ws-sub', `${DEDICATED}/nested`, ['ses-sub']],
    ['ws-other', '/home/u/elsewhere/orkest/host-terminal', ['ses-other']],
    ['ws-scratch', `${P}/orkest/scratch`, ['ses-scratch']],
    ['ws-slash', `${DEDICATED}/`, ['ses-slash']],
  ])
  assert.equal(snapshot.items.length, 4, '前提：四个近似目录')
  assert.equal(r.isHostTerminalSession('ses-sub', snapshot, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-other', snapshot, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-scratch', snapshot, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-slash', snapshot, undefined, `${P}/`), true)
})

test('isHostTerminalSession：工作区快照查不到归属时按会话 cwd 判定；profileDir 缺失恒为假；快照缺失不抛', TODO, async () => {
  const r = await rule()
  const sessions = { byId: { 'ses-archived': { cwd: DEDICATED }, 'ses-user': { cwd: '/home/u/Documents/dsh' } } }
  assert.equal(Object.keys(sessions.byId).length, 2, '前提：两个会话摘要')
  assert.equal(r.isHostTerminalSession('ses-archived', ws([]), sessions, P), true, '已不在工作区成员里（如归档）的会话按 cwd 判定')
  assert.equal(r.isHostTerminalSession('ses-user', ws([]), sessions, P), false)
  assert.equal(r.isHostTerminalSession('ses-archived', undefined, sessions, P), true)
  assert.equal(r.isHostTerminalSession('ses-archived', undefined, undefined, P), false)
  assert.equal(r.isHostTerminalSession('ses-blank', ws([['ws-h', DEDICATED, ['ses-blank']]]), sessions, undefined), false, 'profileDir 缺失：没有规则可比，恒为假')
})
