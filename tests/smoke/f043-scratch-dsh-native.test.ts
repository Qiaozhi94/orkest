/**
 * F043 T014（`FR-008`、`AC-009`）—— dsh 原生成员在草稿目录里干活：真实 dsh（F052 起 0.2.2-rc.5；隔离 `DSH_HOME`、随机端口）+ 真实 Core + 真实 dsh 原生
 * 成员（私有 profile 的 dsh ACP 子进程），模型用脚本化 provider（`e2e/support/fake-llm.ts`，不调真实模型，结果可确定；同
 * `dsh-native.test.ts`）。无项目任务首派用 bash 以**相对路径**写文件 → 文件落在该任务的草稿目录（非 git、初始为空）、不落启动目录；
 * 续派留在原会话；重启后接管续派仍在原会话、原目录。只在 `ORKEST_SMOKE=1` 时跑。
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'

import { e2eBuildMissing, startDsh } from '../../e2e/support/dsh.ts'
import type { Dsh } from '../../e2e/support/dsh.ts'
import { fakeRoute, llmMarker, startFakeLlm } from '../../e2e/support/fake-llm.ts'
import type { FakeLlm } from '../../e2e/support/fake-llm.ts'
import { NATIVE_IMPL } from '../../e2e/support/native.ts'
import { callRemote } from '../../e2e/support/remote.ts'
import { SMOKE_DISABLED_REASON, SMOKE_ENABLED } from './f002-harness.ts'
import { createTask, runDispatch } from './support/f018-smoke.ts'

const SKIP = !SMOKE_ENABLED ? SMOKE_DISABLED_REASON : e2eBuildMissing()

let llm: FakeLlm | undefined
let dsh: Dsh | undefined
let browser: Browser | undefined
let page: Page | undefined

before(async () => {
  if (SKIP !== undefined) return
  llm = await startFakeLlm()
  dsh = await startDsh({ dshNative: true, nativeRoute: fakeRoute(llm.baseURL) })
  browser = await chromium.launch()
  page = await browser.newPage()
  await open()
})
after(async () => {
  await browser?.close()
  await dsh?.stop()
  await llm?.close()
})

async function open(): Promise<void> {
  await P().goto((dsh as Dsh).url)
  await P().click('[data-rail-item="task"]', { timeout: 30_000 })
  await P().waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null, undefined, { timeout: 30_000 })
}
const P = (): Page => page as Page
const L = (): FakeLlm => llm as FakeLlm
interface View { readonly dispatches: readonly { dispatch_id: string; workspace_path?: string }[]; readonly executions: readonly { dispatch_id: string; executor_session_id?: string }[] }
const viewOf = async (roomId: string): Promise<View> => callRemote<View>(P(), 'orkestProjection/roomView', { input: { roomId } })

test('dsh 原生：无项目任务首派在草稿目录写文件（相对路径）、续派同会话、重启接管仍在原会话原目录（AC-009）', { skip: SKIP, timeout: 600_000 }, async () => {
  const { taskId, roomId } = await createTask(P(), 'F043 冒烟：dsh 原生草稿目录', 'standard')
  L().script('f43-write', [{ tool: '^bash$', args: { description: 'write note', command: 'printf F43-NATIVE-MARK > note.txt' } }, { text: '写好了' }])
  const first = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('f43-write')} 写文件`, onPending: () => ({ decision: 'allow' }), timeoutMs: 180_000 })
  assert.equal(first.dispatch.state, 'settled', JSON.stringify(first.dispatch))
  const v1 = await viewOf(roomId)
  const scratch = v1.dispatches.find(d => d.dispatch_id === first.dispatchId)?.workspace_path ?? ''
  assert.match(scratch, new RegExp(`orkest/scratch/task-${taskId}$`, 'u'), '派工记录是该任务的草稿目录')
  assert.equal(existsSync(join(scratch, '.git')), false, '草稿目录不是 git 仓库')
  assert.equal(readFileSync(join(scratch, 'note.txt'), 'utf8'), 'F43-NATIVE-MARK', '成员的 cwd 是草稿目录（相对路径写进了它）')
  assert.equal(existsSync(join((dsh as Dsh).root, 'workspace', 'note.txt')), false, '启动目录（全局目录）没有成员写的文件')
  const session = v1.executions.find(e => e.dispatch_id === first.dispatchId)?.executor_session_id

  L().script('f43-again', [{ tool: '^bash$', args: { description: 'append', command: "printf '%s' -AGAIN >> note.txt" } }, { text: '续上了' }])
  const again = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('f43-again')} 续派`, onPending: () => ({ decision: 'allow' }), timeoutMs: 180_000 })
  assert.equal(again.dispatch.state, 'settled')
  const v2 = await viewOf(roomId)
  assert.equal(v2.dispatches.find(d => d.dispatch_id === again.dispatchId)?.workspace_path, scratch, '续派留在草稿目录')
  assert.equal(v2.executions.find(e => e.dispatch_id === again.dispatchId)?.executor_session_id, session, '续派留在原会话')
  assert.equal(readFileSync(join(scratch, 'note.txt'), 'utf8'), 'F43-NATIVE-MARK-AGAIN')

  await (dsh as Dsh).restart(undefined, { samePort: true })
  await open()
  L().script('f43-restart', [{ tool: '^bash$', args: { description: 'append', command: "printf '%s' -RESTART >> note.txt" } }, { text: '重启后续上了' }])
  const after = await runDispatch(P(), { roomId, comboRef: NATIVE_IMPL, body: `${llmMarker('f43-restart')} 重启后续派`, onPending: () => ({ decision: 'allow' }), timeoutMs: 180_000 })
  assert.equal(after.dispatch.state, 'settled')
  const v3 = await viewOf(roomId)
  assert.equal(v3.dispatches.find(d => d.dispatch_id === after.dispatchId)?.workspace_path, scratch, '重启后仍在草稿目录')
  assert.equal(v3.executions.find(e => e.dispatch_id === after.dispatchId)?.executor_session_id, session, '重启后接管，不换会话')
  assert.equal(readFileSync(join(scratch, 'note.txt'), 'utf8'), 'F43-NATIVE-MARK-AGAIN-RESTART')
})

// F052 FR-011：dsh 原生不支持严格档（入口 tier_unsupported，见 dsh-native.test.ts），这里只跑标准档。
for (const tier of ['standard'] as const) {
  test(`dsh · ${tier} 档在草稿目录（F043-CODE-002，FR-008「审批行为与项目目录一致」）：草稿目录内不问、照常执行`, { skip: SKIP, timeout: 300_000 }, async () => {
    const { taskId, roomId } = await createTask(P(), `F043 冒烟：dsh 原生 ${tier} 档草稿目录`, tier)
    L().script(`f43-tier-${tier}`, [
      { tool: '^bash$', args: { description: 'first', command: 'echo one > denied.txt' } },
      { tool: '^bash$', args: { description: 'second', command: 'echo two > allowed.txt' } },
      { text: `${tier} 档做完` },
    ])
    let n = 0
    const run = await runDispatch(P(), {
      roomId, comboRef: NATIVE_IMPL, body: `${llmMarker(`f43-tier-${tier}`)} 两步写文件`, timeoutMs: 180_000,
      onPending: () => ({ decision: n++ === 0 ? 'deny' : 'allow' }),
    })
    assert.equal(run.dispatch.state, 'settled', JSON.stringify(run.dispatch))
    const scratch = (await viewOf(roomId)).dispatches.find(d => d.dispatch_id === run.dispatchId)?.workspace_path ?? ''
    assert.match(scratch, new RegExp(`orkest/scratch/task-${taskId}$`, 'u'))
    assert.equal(run.pending.length, 0, '标准档草稿目录内不来问（草稿目录就是沙箱工作区）')
    assert.equal(readFileSync(join(scratch, 'denied.txt'), 'utf8'), 'one\n')
    assert.equal(readFileSync(join(scratch, 'allowed.txt'), 'utf8'), 'two\n')
  })
}
