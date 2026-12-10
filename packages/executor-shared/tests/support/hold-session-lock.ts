/**
 * 测试用独立进程：以写方式打开一个 dsh 会话并一直持有它的写锁（内核 flock），模拟「另一个进程占着该成员会话」
 * ——实例锁不在它手里，所以新实例照常激活、只有这一个会话的启动接管撞冲突。F036 T006 的 e2e 用它造「接管失败」。
 *
 * 用法：node hold-session-lock.ts <会话持久化根> <sessionId>；持有后打印 `held`，收到 SIGTERM 放锁退出。
 * 放在 executor-shared 的测试支架里：`@deepseek-ai/dsh-session-persistence-jsonl` 是本包的 devDependency。
 */
import { Context } from '@deepseek-ai/cordis'
import { SessionStore } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'

const [root, sessionId] = process.argv.slice(2)
if (root === undefined || sessionId === undefined) throw new Error('用法：hold-session-lock.ts <root> <sessionId>')

const ctx = new Context()
await ctx.plugin(SessionStore)
await ctx.plugin(JsonlPersistence, { root })
const persistence = ctx.get('sessionPersistence') as unknown as { open(id: string, access: 'write'): Promise<{ close(): Promise<void> }> }
const handle = await persistence.open(sessionId, 'write')
process.stdout.write('held\n')
process.once('SIGTERM', () => {
  void handle.close().finally(() => ctx.fiber.dispose()).finally(() => process.exit(0))
})
setInterval(() => {}, 60_000)
