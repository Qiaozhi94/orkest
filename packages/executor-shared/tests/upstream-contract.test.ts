/**
 * T024 / IR-002 —— 本 Feature 消费的 dsh 契约的上游契约测试。
 *
 * 纪律：**缺失即红，不得 skip 成绿**。这里每一条断言都直接引用上游导出：上游删掉符号时
 * ESM 命名导入会让整个文件加载失败（最响的失败），上游改形状时下面的断言失败。
 *
 * 覆盖 spec IR-002 的六项：`agents.register`、`sessions.prepare`、
 * `sessionPersistence.open/read/append`、`createScope`、`interruptedTurnClosers`、`commands.register`，
 * 外加 `sessions.prepare` 的恢复入参形状（`RestoredSessionOptions` 四个字段）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { CommandRuntime } from '@deepseek-ai/dsh-commands'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { SessionStore, interruptedTurnClosers } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'

import { restoredSessionOptions } from '../src/takeover.ts'
import type { PersistedHandleLike } from '../src/takeover.ts'

/**
 * 编译期断言：上游真实句柄类型必须满足本 Feature 冻结的 `PersistedHandleLike`（不满足则
 * `npm run typecheck` 红）。
 *
 * ⚠️ **已知缺口（需 parent 裁决，本片不单方面改冻结接口）**：上游 `Session.append` 是
 * 泛型 `<T extends SessionEventType>(type: T, …)`，而冻结的 `SessionLike.append` 收 `string`。
 * TS 无法把该泛型签名实例化到 `string`（`string` 不满足 `T` 的约束 `SessionEventType`），
 * 因此**真实 `Session` 不能赋给 `SessionLike`**——服务层装配 `deps.sessions.prepare` 时会撞
 * TS2322，需要显式收窄或改冻结签名。这里只锁不依赖该缺口的部分。
 */
type RealHandleSatisfiesPersistedHandleLike = SessionHandle extends PersistedHandleLike ? true : false
type RealSessionIdIsString = Session['id'] extends string ? true : false
const realHandleSatisfiesPersistedHandleLike: RealHandleSatisfiesPersistedHandleLike = true
const realSessionIdIsString: RealSessionIdIsString = true

/** 读 shipped 的 `.d.ts`：上游类型面（RPC 服务名与方法签名）无法在运行时反射，只能读声明文件。 */
function shippedTypes(pkg: string): string {
  const manifestPath = fileURLToPath(import.meta.resolve(`${pkg}/package.json`))
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    exports: Record<string, { types?: string } | string | undefined>
  }
  const parts: string[] = []
  // 根入口与 `./types` 子路径都读：`RestoredSessionOptions` 这类内部类型只出现在后者。
  for (const subpath of ['.', './types']) {
    const entry = manifest.exports[subpath]
    const types = typeof entry === 'object' ? entry.types : undefined
    if (types !== undefined) parts.push(readFileSync(join(dirname(manifestPath), types), 'utf8'))
  }
  assert.ok(parts.length > 0, `${pkg} 没有可读的类型声明入口，无法核对类型面`)
  return parts.join('\n')
}

test('dsh-agent：AgentRegistry.register 存在于原型，并在最小 Cordis 容器里返回 disposer', async () => {
  assert.equal(typeof AgentRegistry.prototype.register, 'function')
  const ctx = new Context()
  const agents = new AgentRegistry(ctx)
  const agent = { id: 'session-contract-1', session: { id: 'session-contract-1' }, ctx }
  // register 的返回值既是注销闭包、又是可 await 的 thenable：**必须 await 才代表已发布**。
  const dispose = await agents.register(agent as never)
  assert.equal(typeof dispose, 'function', 'register 必须返回注销闭包')
  assert.equal(agents.get('session-contract-1' as never), agent, '注册后必须可解析到该 agent')
  // 注意：返回值是可调用对象，直接交给 assert.rejects 会被当成「async 函数」调用掉，故包一层。
  await assert.rejects(
    async () => { await agents.register(agent as never) },
    /already registered/u,
    '同 id 二次注册必须明确失败',
  )
  assert.equal(agents.get('session-contract-1' as never), agent, '二次注册失败不得动到已有条目')
  await dispose()
  assert.equal(agents.get('session-contract-1' as never), undefined, 'disposer 必须注销 agent')
})

test('dsh-session：导出 interruptedTurnClosers，未闭合轮次返回非空补闭合', () => {
  assert.equal(typeof interruptedTurnClosers, 'function')
  const closers = interruptedTurnClosers([
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  ] as never)
  assert.ok(closers.length > 0, '未闭合的 turn/start 必须补出闭合事件')
  assert.equal(closers.at(-1)?.type, 'turn/end')
  assert.deepEqual(
    interruptedTurnClosers([
      { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ] as never),
    [],
    '已闭合的日志不得补写',
  )
})

test('dsh-session：sessions.prepare 存在，且恢复入参就是 RestoredSessionOptions 四字段', () => {
  assert.equal(typeof SessionStore.prototype.prepare, 'function')
  const options = restoredSessionOptions(
    { header: { id: 's' }, inheritedEventCount: 0 },
    { events: [], eventState: 'detached' },
    [],
  )
  assert.deepEqual(Object.keys(options).sort(), ['eventState', 'inheritedEventCount', 'meta', 'seed'])
  const types = shippedTypes('@deepseek-ai/dsh-session')
  const start = types.indexOf('interface RestoredSessionOptions')
  assert.ok(start >= 0, '上游 types 里必须仍有 RestoredSessionOptions')
  const restored = types.slice(start, types.indexOf('\n}', start))
  for (const field of ['seed', 'meta', 'inheritedEventCount', 'eventState']) {
    assert.match(restored, new RegExp(`readonly ${field}\\b`, 'u'), `RestoredSessionOptions.${field} 消失`)
  }
})

test('dsh-scope：createScope(ctx,key) 返回 {ctx,dispose} 且 scopeOf(scope.ctx) === key', async () => {
  const ctx = new Context()
  // 上游 `ScopeKey = object`：scope key 是**对象身份**（真实用法是 agent 自身），不是字符串。
  const key = { agent: 'contract' }
  const scope = createScope(ctx, key)
  assert.equal(typeof scope.ctx, 'object')
  assert.equal(typeof scope.dispose, 'function')
  assert.equal(scopeOf(scope.ctx), key, 'scope 注册是 prompt 命令路径的硬前提（FR-005）')
  assert.equal(scopeOf(ctx), undefined, '未加 scope 的上下文不得被误认为已带 scope')
  await scope.dispose()
})

test('dsh-session-persistence：导出 open(id, access) 语义的会话持久化服务与句柄形状', () => {
  assert.equal(typeof SessionPersistence, 'function', '必须导出 SessionPersistence 服务类')
  const types = shippedTypes('@deepseek-ai/dsh-session-persistence')
  assert.match(types, /abstract open\(id: SessionId, access: SessionAccess/u, 'open(id, access) 签名消失')
  assert.match(types, /sessionPersistence: SessionPersistence/u, 'ctx.sessionPersistence 服务名消失')
  const handleTypes = readFileSync(
    join(dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-session-persistence/package.json'))), 'lib/types/handle.d.ts'),
    'utf8',
  )
  for (const member of ['readonly header', 'readonly inheritedEventCount', 'read(', 'append(', 'close(']) {
    assert.ok(handleTypes.includes(member), `SessionHandle.${member} 消失`)
  }
  assert.equal(realHandleSatisfiesPersistedHandleLike, true)
})

test('dsh-commands：存在 CommandRuntime（slash command 入口）且原型上有 register', () => {
  assert.equal(typeof CommandRuntime, 'function')
  assert.equal(typeof CommandRuntime.prototype.register, 'function', 'commands.register 是 FR-006 第二层入口')
  const types = shippedTypes('@deepseek-ai/dsh-commands')
  assert.match(types, /register\(/u, 'CommandRuntime.register 签名消失')
})

test('编译期断言：上游 Session / SessionHandle 满足本 Feature 消费的类型面', () => {
  assert.equal(realHandleSatisfiesPersistedHandleLike, true, 'SessionHandle 必须满足 PersistedHandleLike')
  assert.equal(realSessionIdIsString, true, 'Session.id 必须仍是字符串（会话身份）')
})

/**
 * F037 AC-004：Core 重启对账靠错误名区分「会话不存在」与「日志读不出」（F037 design §2，按 `name` 而非 `instanceof`，
 * 静默失效清单 #21 同类）。上游改名或改成别的抛法（返回空、抛通用错误）时这里当场变红。
 */
test('dsh-session-persistence-jsonl：以只读打开不存在的会话，抛出名为 SessionPersistenceNotFoundError 的错误', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orkest-f037-absent-'))
  const ctx = new Context()
  try {
    await ctx.plugin(JsonlPersistence, { root, compression: 'none' })
    const persistence = ctx.get('sessionPersistence') as { open(id: string, access: 'read'): Promise<unknown> }
    await assert.rejects(persistence.open('ses_f037_absent', 'read'), (error: unknown) => {
      assert.ok(error instanceof Error, '必须抛 Error 实例')
      assert.equal(error.name, 'SessionPersistenceNotFoundError')
      return true
    })
  } finally {
    await ctx.fiber.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
