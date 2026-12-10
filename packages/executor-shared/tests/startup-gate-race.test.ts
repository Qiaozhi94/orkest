/**
 * F036 T004（`US-001`, `FR-001`, `AC-001`）：「浏览器查询先于 claim」的竞态在门控下不成立。
 *
 * 夹具见 `support/gate-harness.ts`（真实 Cordis + 真实存储域 + 真实 jsonl 写锁；「Web 服务」一启动就以写方式打开成员会话）。
 * - Web 服务 inject `orkestStartupGate` → 只能在启动 claim 结算后启动，写打开被拒，会话归 Orkest；
 * - 去掉这条 inject（= 没有门控）→ 它抢在 claim 之前拿走写句柄，Orkest 的 claim 撞冲突——第二条用例锁定这个反例，
 *   保证第一条用例对门控敏感（去掉门控即红）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { bootGate, seedSessions } from './support/gate-harness.ts'
import { tempRoot } from '../../core-storage/tests/support/real-domain.ts'

const SESSION = 'ses_f036_gate_race'

test('T004：Web 服务 inject 门控 → 启动 claim 先取写句柄，页面触发的自带恢复写打开被拒，会话归 Orkest（claimed）', async () => {
  const tmp = await tempRoot()
  try {
    await seedSessions(tmp.root, [SESSION])
    const h = await bootGate(tmp.root, { sessionId: SESSION })
    try {
      await h.until(/启动门控已打开（等 \d+ms）/)
      for (let i = 0; i < 300 && h.web.outcome === undefined; i++) await new Promise(r => setTimeout(r, 10))
      const web = await h.web.outcome
      assert.match(web ?? '', /^rejected: /, `自带恢复必须撞写锁：${web}`)
      assert.match(h.log(), new RegExp(`启动接管：${SESSION}=claimed`))
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})

test('T004 反例（锁定第一条对门控敏感）：Web 服务不 inject 门控 → 自带恢复抢先拿走写句柄，Orkest 的 claim 落空', async () => {
  const tmp = await tempRoot()
  try {
    await seedSessions(tmp.root, [SESSION])
    const h = await bootGate(tmp.root, { sessionId: SESSION, webInjectsGate: false })
    try {
      assert.equal(await h.web.outcome, 'acquired', '无门控时页面查询先于 claim')
      await h.until(/\[orkest\] 启动接管：/)
      assert.match(h.log(), new RegExp(`启动接管：${SESSION}=failed`))
    } finally { await h.close() }
  } finally { await tmp.cleanup() }
})
