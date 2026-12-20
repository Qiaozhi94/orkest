/**
 * F046 代码检视 Round 1 回归：
 * - F046-CODE-002（AC-012 运行期防护）：登录弹窗的启动闸 `createLoginLauncher`（`views/runtime/login-launch.ts`）——
 *   已登录时在 `confirm()` 之前 `begin()` 不调 start（不建终端、不运行命令）；未登录 / 登录态未知直接启动；只启动一次；取消即结束。
 *   弹窗只经它启动（结构断言：`login-dialog.tsx` 不直接调 start）。
 * - F046-CODE-008：会话面在 Core 的 `profileDir` 读回之前按成员清单未知处理（一个 dsh 会话都不列），读回后（含明确没有）才放行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { MemberIds } from '../src/client/views/threads/native-model.ts'

interface FakeSession { cancelled: number; cancel(): void | Promise<void> }
const fakeSession = (cleanup?: Promise<void>): FakeSession => ({
  cancelled: 0,
  cancel() {
    this.cancelled += 1
    return cleanup
  },
})

async function launcherApi(): Promise<{ createLoginLauncher(auth: { readonly state: string } | undefined, start: () => Promise<FakeSession>, signsOut?: boolean): { readonly confirming: boolean; confirm(): void; begin(): Promise<FakeSession> | undefined; cancel(): Promise<void> | undefined } }> {
  return await import('../src/client/views/runtime/login-launch.ts') as never
}

test('F046-CODE-002：已登录时 confirm() 之前 begin() 不调 start；confirm 后恰调一次', async () => {
  const { createLoginLauncher } = await launcherApi()
  let starts = 0
  const l = createLoginLauncher({ state: 'signed_in' }, async () => { starts += 1; return fakeSession() })
  assert.equal(l.confirming, true, '已登录：先停在确认步')
  assert.equal(l.begin(), undefined, '确认前不启动')
  assert.equal(starts, 0, '确认前没有调 start（不建登录终端、不运行登录命令）')
  l.confirm()
  assert.equal(l.confirming, false)
  const p = l.begin()
  assert.ok(p !== undefined)
  assert.equal(l.begin(), p, '重复 begin 返回同一次启动')
  await p
  assert.equal(starts, 1, '只启动一次')
})

test('F047 FR-007：重新登录不会先注销的执行器（signsOut = false，agy）已登录也直接启动、不出确认步', async () => {
  const { createLoginLauncher } = await launcherApi()
  let starts = 0
  const l = createLoginLauncher({ state: 'signed_in' }, async () => { starts += 1; return fakeSession() }, false)
  assert.equal(l.confirming, false, '不停在「先注销」确认步')
  await l.begin()
  assert.equal(starts, 1)
})

test('F046-CODE-002：未登录、登录态读不出、没有登录态时直接启动（不出确认步）', async () => {
  const { createLoginLauncher } = await launcherApi()
  for (const auth of [{ state: 'signed_out' }, { state: 'unknown' }, undefined]) {
    let starts = 0
    const l = createLoginLauncher(auth, async () => { starts += 1; return fakeSession() })
    assert.equal(l.confirming, false, `${JSON.stringify(auth)}：不出确认步`)
    await l.begin()
    assert.equal(starts, 1)
  }
})

test('F046-CODE-002：取消——已启动的会话 cancel；启动还没返回时取消，返回后立即 cancel；确认前取消什么都不启动', async () => {
  const { createLoginLauncher } = await launcherApi()
  const s1 = fakeSession()
  const l1 = createLoginLauncher(undefined, async () => s1)
  await l1.begin()
  l1.cancel()
  assert.equal(s1.cancelled, 1)
  const s2 = fakeSession()
  let release: (s: FakeSession) => void = () => {}
  const l2 = createLoginLauncher(undefined, () => new Promise(r => { release = r }))
  const p2 = l2.begin()
  l2.cancel()
  release(s2)
  await p2
  await new Promise(r => { setTimeout(r, 0) })
  assert.equal(s2.cancelled, 1, '启动中途取消：返回的会话随即结束')
  let starts = 0
  const l3 = createLoginLauncher({ state: 'signed_in' }, async () => { starts += 1; return fakeSession() })
  l3.cancel()
  l3.confirm()
  assert.equal(l3.begin(), undefined, '取消后不再启动')
  assert.equal(starts, 0)
})

test('改用终端：弹窗尚在启动时，取消等待其终端关闭并传回清理结果', async () => {
  const { createLoginLauncher } = await launcherApi()
  let finishStart!: (value: FakeSession) => void
  let rejectClose!: (reason: Error) => void
  const opening = new Promise<FakeSession>(resolve => { finishStart = resolve })
  const cleanup = new Promise<void>((_resolve, reject) => { rejectClose = reject })
  const session = fakeSession(cleanup)
  const launcher = createLoginLauncher(undefined, () => opening)
  const started = launcher.begin()
  const closing = launcher.cancel()
  assert.ok(closing !== undefined)
  assert.equal(launcher.cancel(), closing)
  let settled = false
  const observed = closing.finally(() => { settled = true })
  finishStart(session)
  await started
  assert.equal(session.cancelled, 1)
  assert.equal(settled, false, '宿主尚未确认清理，不能继续打开右栏')
  const failure = new Error('关闭终端失败')
  rejectClose(failure)
  await assert.rejects(observed, failure)
})

test('F046-CODE-002 结构：login-dialog.tsx 只经 createLoginLauncher 启动登录，初始确认态取自它', () => {
  const src = readFileSync(new URL('../src/client/views/runtime/login-dialog.tsx', import.meta.url), 'utf8')
  // F046-CODE-010：初始闸必须拿到该执行器的登录态（传 undefined 会让已登录也直接启动）；卸载重挂的新闸只在确认已过时才不带登录态
  assert.match(src, /useRef\(createLoginLauncher(<[^>]*>)?\(e\.auth,/u, '初始启动闸带上 e.auth')
  assert.match(src, /createLoginLauncher(<[^>]*>)?\(passed \? undefined : e\.auth,/u, '重挂的新闸：确认未过时仍带 e.auth')
  assert.doesNotMatch(src, /launch\.current\.start\(|\bstart\(e\.executorId/u, '弹窗不绕过启动闸直接调 start')
  assert.match(src, /\.confirming\b/u, '确认步取自启动闸')
})

test('F046-CODE-008：profileDir 读回之前成员清单按未知处理（一个 dsh 会话都不列）；读回后（含 null = Core 没报）原样放行', async () => {
  const { gateMemberByProfileDir } = await import('../src/client/views/threads/member-gate.ts') as { gateMemberByProfileDir(m: MemberIds, dir: string | null | undefined): MemberIds }
  const ready: MemberIds = { state: 'ready', ids: new Set(['m1']) }
  assert.equal(gateMemberByProfileDir(ready, undefined).state, 'unknown', '读回之前：不列')
  assert.equal(gateMemberByProfileDir(ready, '/p'), ready, '读回：放行')
  assert.equal(gateMemberByProfileDir(ready, null), ready, 'Core 明确没报 profileDir：放行（无从排除）')
  const unknown: MemberIds = { state: 'unknown' }
  assert.equal(gateMemberByProfileDir(unknown, '/p'), unknown)
})
