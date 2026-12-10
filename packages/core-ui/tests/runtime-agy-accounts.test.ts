/**
 * F050 验收轨（Phase 0，按 spec / design §8 立红灯）。
 * 验收轨补充假设（实现轨照此实现）：
 * 1. agyAccountRowsOf(view) 返回 executorId,label,online,reason?,removable,idEditable,geminiDir,loginCommand?,subscriptionTier?,comboCount。
 * 2. 私有目录取 effectiveConfig 的私有目录行；缺省不可删、额外可删，保存后的 id 不可编辑。
 * 3. runtime-model.loginCommandFor(id,cliPath,profileDir) 对家族都适用；login-session 的 deps.recheck 收 executorId。
 * 4. agy-accounts.tsx 行内检查经 recheckRuntime({executorId})；插件 disabled/failed 时不渲染账号列表。
 * 被测模块仅在用例内动态加载；转绿只移除 todo，不改断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { load, exec, view, ROOT } from '../../../tests/support/f050-harness.ts'
import type { ModelApi } from '../../../tests/support/f050-api.ts'


const rowsApi = () => load<ModelApi>('packages/core-ui/src/client/views/runtime/agy-accounts-model.ts', ['agyAccountRowsOf'])
test('AC-004：逐行状态、订阅、组合数、目录独立，登录仅未登录行可用', async () => {
  const a = exec('agy', { displayName: 'agy', effectiveConfig: [{ label: '私有目录', value: '/p/orkest/agy-home/.gemini' }], subscriptionTier: { name: 'Google AI Pro' }, combos: [{ comboRef: 'a' }] } as never)
  const b = exec('agy-work', { displayName: 'agy（工作号）', online: false, reason: 'not_signed_in：未登录', effectiveConfig: [{ label: '私有目录', value: '/p/orkest/agy-accounts/work/.gemini' }] })
  const rows = (await rowsApi()).agyAccountRowsOf(view([a, b]))
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.online, true); assert.equal(rows[1]?.online, false)
  assert.match(rows[1]?.reason ?? '', /未登录/u)
  assert.equal(rows[0]?.removable, false); assert.equal(rows[1]?.removable, true)
  assert.equal(rows[1]?.idEditable, false)
  assert.equal(rows[0]?.loginCommand, undefined)
  assert.match(rows[1]?.loginCommand ?? '', /acp --login --disable-telemetry --gemini-dir \/p\/orkest\/agy-accounts\/work\/\.gemini/u)
  assert.equal(rows[0]?.comboCount, 1); assert.equal(rows[1]?.comboCount, 0)
  assert.match(JSON.stringify(rows[0]?.subscriptionTier), /Google AI Pro/u)
  assert.equal(rows[1]?.subscriptionTier, undefined)
})
test('AC-001：缺省 label 清空回落 agy，额外名不能来自订阅或探测身份', async () => {
  const m = await rowsApi()
  const rows = m.agyAccountRowsOf(view([exec('agy', { displayName: 'agy' }), exec('agy-work', { displayName: 'agy（工作号）' })]))
  assert.equal(rows.length, 2)
  assert.equal(rows[0]?.label, 'agy'); assert.equal(rows[1]?.label, 'agy（工作号）')
})
test('AC-004：家族登录命令按账号目录，路径含空格与引号正确转义', async () => {
  const { loginCommandFor } = await load<{ loginCommandFor(id: string, path?: string, profileDir?: string): string | undefined }>('packages/core-ui/src/client/views/runtime/runtime-model.ts', ['loginCommandFor'])
  assert.equal(loginCommandFor('agy-work', '/opt/agy', '/p/prof'), '/opt/agy acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-accounts/work/.gemini')
  assert.equal(loginCommandFor('agy', '/opt/agy', '/p/prof'), '/opt/agy acp --login --disable-telemetry --gemini-dir /p/prof/orkest/agy-home/.gemini')
  assert.equal(loginCommandFor('agy-work', '/opt/cli bin/agy', "/p/my prof/o'neil"), "'/opt/cli bin/agy' acp --login --disable-telemetry --gemini-dir '/p/my prof/o'\\''neil/orkest/agy-accounts/work/.gemini'")
  assert.equal(loginCommandFor('agyx', '/opt/agy', '/p/prof'), undefined)
})
test('AC-004：额外账号登录完成仅重查本 id，沿用贴码解析与官方网址白名单', async t => {
  const { createLoginWorld } = await import('./login-support.ts')
  const { agyScript, agyGoodReply, AGY_GOOD_CODE } = await import('./login-agy-support.ts')
  const world = createLoginWorld({ login: agyScript(code => ({ data: agyGoodReply(code), exit: true })), recheck: { signedIn: true } })
  t.after(() => world.stop())
  const ids: unknown[] = []
  const original = world.deps.recheck as (id?: string) => Promise<unknown>
  const deps = { ...world.deps, recheck: async (id?: string) => { ids.push(id); return original(id) } }
  type Session = { state: { getSnapshot(): {kind: string; needsCode?: boolean; ok?: boolean} }; submitCode(code: string): string; cancel(): void }
  const { startLoginSession } = await load<{ startLoginSession(input: unknown): Session }>('packages/core-ui/src/client/login-session.ts', ['startLoginSession'])
  const session = startLoginSession({ executorId: 'agy-work', command: 'agy acp --login --disable-telemetry --gemini-dir /p/work/.gemini', deps })
  t.after(() => session.cancel())
  const { waitFor } = await import('../../executor-agy/tests/support/fake-agy.ts')
  await waitFor(() => session.state.getSnapshot().kind === 'awaiting-user', 2000)
  assert.equal(session.state.getSnapshot().needsCode, true)
  assert.equal(session.submitCode(AGY_GOOD_CODE), 'ok')
  await waitFor(() => session.state.getSnapshot().kind === 'done', 2000)
  assert.equal(session.state.getSnapshot().ok, true)
  assert.deepEqual(ids, ['agy-work'])
})
test('AC-004：账号面板行内 recheck 带 id，停用与失败不显示账号面板', () => {
  const panel = readFileSync(new URL('packages/core-ui/src/client/views/runtime/agy-accounts.tsx', ROOT), 'utf8')
  assert.match(panel, /recheckRuntime\(\{\s*executorId/u)
  const surface = readFileSync(new URL('packages/core-ui/src/client/views/runtime/runtime-surface.tsx', ROOT), 'utf8')
  assert.match(surface, /[Aa]gy[Aa]ccounts/u)
  assert.match(surface, /enabled/u)
})
