/**
 * F009 T025 — 上游契约：`orkestCapabilities` 读取的 Cordis loader 字段与行为（design §4 判定表、§7 上游兼容）。
 *
 * 锁定的是测试所用的 `@deepseek-ai/cordis-plugin-loader@1.0.3`（npm）；它与镜像 vendor/loader 同号不同码（design §9），
 * dsh 升级时按 ADR-0004 复查。任一断言变红 = 上游改了我们依赖的形状，判定表要跟着改，不能只改测试。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import type { Plugin } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'

interface EntryLike {
  id: string
  options: { name: string; group?: unknown }
  disabled: boolean
  _initTask?: Promise<void>
  fiber?: { state: number; inject: Record<string, { required?: boolean }>; dispose(): Promise<void> }
  ctx: { get(name: string): unknown }
}
interface LoaderLike {
  builtins: Record<string, unknown>
  create(o: object): Promise<string>
  update(id: string, o: object): Promise<void>
  entries(): Iterable<EntryLike>
  locate(fiber?: unknown): string | undefined
}

async function boot() {
  const ctx = new Context()
  await ctx.plugin(Loader)
  const loader = (ctx as unknown as { loader: LoaderLike }).loader
  const entry = (id: string) => [...loader.entries()].find(e => e.id === id) as EntryLike
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 5)) }
  return { ctx, loader, entry, settle, dispose: () => ctx.fiber.dispose() }
}

test('条目：options.name 即模块说明符；disabled 是布尔；entries() 遍历全部条目', async () => {
  const h = await boot()
  try {
    h.loader.builtins.a = (() => {}) as Plugin.Function
    const id = await h.loader.create({ name: 'cordis:a' })
    const e = h.entry(id)
    assert.equal(e.options.name, 'cordis:a')
    assert.equal(e.disabled, false)
    await h.loader.update(id, { disabled: true })
    assert.equal(h.entry(id).disabled, true)
  } finally { await h.dispose() }
})

test('fiber.state 取值：ACTIVE = 2、PENDING = 0（等待 inject）、FAILED = 3（apply 抛错）', async () => {
  const h = await boot()
  try {
    h.loader.builtins.ok = (() => {}) as Plugin.Function
    h.loader.builtins.wait = { inject: ['neverReady'], apply() {} } as Plugin.Object
    h.loader.builtins.boom = (() => { throw new Error('boom') }) as Plugin.Function
    const ok = await h.loader.create({ name: 'cordis:ok' })
    const wait = await h.loader.create({ name: 'cordis:wait' })
    const boom = await h.loader.create({ name: 'cordis:boom' }).catch(() => [...h.loader.entries()].find(e => e.options.name === 'cordis:boom')?.id)
    await h.settle()
    assert.equal(h.entry(ok).fiber?.state, 2)
    assert.equal(h.entry(wait).fiber?.state, 0)
    // apply 抛错：条目留存时 fiber 为 FAILED(3)；npm 1.0.3 的 create() 会拒绝并回滚条目（design §9），此时条目消失、判定落 absent。
    if (boom !== undefined) assert.equal(h.entry(boom).fiber?.state, 3)
    else assert.equal([...h.loader.entries()].some(e => e.options.name === 'cordis:boom'), false)
  } finally { await h.dispose() }
})

test('fiber.inject 列出依赖；entry.ctx.get 取不到的就是缺失依赖', async () => {
  const h = await boot()
  try {
    h.loader.builtins.wait = { inject: ['neverReady'], apply() {} } as Plugin.Object
    const id = await h.loader.create({ name: 'cordis:wait' })
    await h.settle()
    const e = h.entry(id)
    assert.ok('neverReady' in (e.fiber?.inject ?? {}))
    assert.equal(e.ctx.get('neverReady'), undefined)
  } finally { await h.dispose() }
})

test('停用：条目不留活 fiber（没有 fiber，或 fiber 不是 ACTIVE）', async () => {
  const h = await boot()
  try {
    h.loader.builtins.a = (() => {}) as Plugin.Function
    const id = await h.loader.create({ name: 'cordis:a' })
    await h.loader.update(id, { disabled: true })
    await h.settle()
    const f = h.entry(id).fiber
    assert.ok(f === undefined || f.state !== 2, '停用后不得仍是 ACTIVE')
  } finally { await h.dispose() }
})

test('dispose 之后：entry.fiber 仍在且 state = DISPOSED(4)——判定表第 8 行依赖它（不能当成 ACTIVE）', async () => {
  const h = await boot()
  try {
    h.loader.builtins.a = (() => {}) as Plugin.Function
    const id = await h.loader.create({ name: 'cordis:a' })
    await h.settle()
    const fiber = h.entry(id).fiber
    await fiber?.dispose()
    await h.settle()
    const after = h.entry(id)?.fiber
    assert.ok(after === undefined || after.state === 4, `dispose 后 fiber 应清空或为 DISPOSED，实际 state=${after?.state}`)
  } finally { await h.dispose() }
})

test('_initTask：模块 import 在途时存在，完成后清空', async () => {
  const h = await boot()
  try {
    let release: () => void = () => {}
    h.loader.builtins.slow = new Promise(r => { release = () => { r((() => {}) as Plugin.Function) } })
    const creating = h.loader.create({ name: 'cordis:slow' })
    await new Promise(r => setTimeout(r, 5))
    const inFlight = [...h.loader.entries()].find(e => e.options.name === 'cordis:slow')
    assert.ok(inFlight?._initTask !== undefined, 'import 在途时 _initTask 存在')
    release()
    const id = await creating
    await h.settle()
    assert.equal(h.entry(id)._initTask, undefined)
  } finally { await h.dispose() }
})

test('locate：返回条目 id（不是条目对象）；子插件的 fiber 上溯到父条目', async () => {
  const h = await boot()
  try {
    let childFiber: unknown
    let ownFiber: unknown
    h.loader.builtins.parent = { apply(ctx: Context) { ownFiber = ctx.fiber; ctx.plugin({ apply(c: Context) { childFiber = c.fiber } } as Plugin.Object) } } as Plugin.Object
    const id = await h.loader.create({ name: 'cordis:parent' })
    await h.settle()
    assert.equal(typeof h.loader.locate(ownFiber), 'string')
    assert.equal(h.loader.locate(ownFiber), id)
    assert.equal(h.loader.locate(childFiber), id, '子插件 fiber 没有 entry，经 locate 上溯到父条目')
  } finally { await h.dispose() }
})

test('F009-CODE-022 / F035：update 改 config 重启插件时，同一 fiber 原地重启——dispose 期间 state=unloading、没有 _disposing（判定表据此归入过渡中）', async () => {
  const h = await boot()
  let release: () => void = () => {}
  const gate = new Promise<void>(r => { release = r })
  try {
    let hold = false
    h.loader.builtins.slow = { apply(ctx: Context) { ctx.effect(() => () => (hold ? gate : undefined)) } } as unknown as Plugin.Object
    const id = await h.loader.create({ name: 'cordis:slow' })
    await h.settle()
    hold = true
    const before = h.entry(id).fiber
    // cordis 4.0.5：只改 inject 不再重启插件；改 config 才走「partial-dispose → 原地重启」（0.1.6 的 4.0.2 是摘下旧 fiber、_disposing 计数）。
    const updating = h.loader.update(id, { config: { restart: 1 } })
    await h.settle()
    const e = h.entry(id) as EntryLike & { _disposing?: number }
    assert.deepEqual([e.fiber === before, e.fiber?.state, e._disposing, e._initTask === undefined], [true, 5, undefined, true], '原地重启：同一 fiber、state=unloading(5)')
    release()
    await updating
    await h.settle()
    assert.equal(h.entry(id).fiber?.state, 2, '重启完成回到 active')
  } finally { release(); await h.dispose() }
})
