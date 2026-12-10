/**
 * T102 / US-001 / AC-003；承接 T011。
 * 复用 T001 原日志及 T002/T003 已入库的修复产物，不再生成历史日志。Core 历史引用只经
 * CoreStore.put 写入（#11），不回填 mode（#7）；真实 JSONL 读盘、接管和续派证明历史仍可用。
 * 0.2.1 下先用真实 catalog 做 dry-run，随后 Core 读回答 / 轨迹 / 审批；不锁校验错误文本。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { freezeCombo } from '@qiaozhi/orkest-contracts'
import { executionIdOf } from '@qiaozhi/orkest-core-domain'
import { accepted, createHarness, REPO, sessionRequire, stamp } from './harness.ts'
import { loadValidator, readPhysicalRows } from './v4-catalog.ts'

const ROOT = join(REPO, 'packages/executor-shared/tests/fixtures')
const repairedRoot = join(ROOT, 'v3-member-session-repaired')
const originalRoot = join(ROOT, 'v3-member-session')
const FIXTURE_SESSIONS = ['ses_f035_fixture_a', 'ses_f035_fixture_b', 'ses_f035_fixture_c'] as const
const logPath = (root: string, compression: 'none' | 'zstd', id: string) => join(root, compression, '--fixture-workspace--', id, compression === 'none' ? 'session.v3.jsonl' : 'session.v3.jsonl.zstd')

type Row = { version?: number; type?: string; seq?: number; data?: { id?: string; message?: { id?: string } } }
const messageIds = (rows: Row[]) => rows.map(r => r.data?.message?.id ?? (r.type === 'user/message' ? r.data?.id : undefined)).filter(id => id !== undefined)

test('J2 夹具：三个旧 V3 会话均有入库修复产物——仍是 V3、确有改动、序号稠密、消息 id 与顺序不变；原文件字节不变', async () => {
  // 修复工具（tools/session-repair）随 F035 收口退役；入库产物与修复纯函数的逐字段一致性由退役前的 dry-run 测试锁定过。
  for (const id of FIXTURE_SESSIONS) {
    const sourcePath = logPath(originalRoot, 'none', id)
    const before = await readFile(sourcePath)
    const [oldHeader, ...oldRows] = readPhysicalRows(sourcePath) as Row[]
    const [newHeader, ...newRows] = readPhysicalRows(logPath(repairedRoot, 'none', id)) as Row[]
    assert.deepEqual([oldHeader?.version, newHeader?.version], [3, 3])
    assert.notDeepEqual(newRows, oldRows, `${id} 需要修复（补事件或重编轮号）`)
    assert.deepEqual(newRows.map(r => r.seq), newRows.map((_, i) => i), '事件序号稠密')
    assert.deepEqual(messageIds(newRows).filter(m => messageIds(oldRows).includes(m)), messageIds(oldRows), '原消息 id 全在、顺序不变')
    assert.deepEqual(await readFile(sourcePath), before)
  }
})

async function upgrade(compression: 'none' | 'zstd', requireV4: boolean) {
  const installed = sessionRequire('@deepseek-ai/dsh-session/package.json') as { version: string }
  // 在 0.2.1 上严格遵循 runbook：先校验全部候选，再允许宿主消费它们。
  // 0.1.6 没有这个 catalog，todo 仍会在下面真实读盘的 V4 行为断言处失败，不能误绿。
  if (requireV4 && !installed.version.startsWith('0.1.6-')) {
    const validate = await loadValidator(dirname(sessionRequire.resolve('@deepseek-ai/dsh-session-persistence-jsonl/package.json')))
    for (const id of FIXTURE_SESSIONS) {
      assert.throws(() => validate(logPath(originalRoot, compression, id)), '旧夹具 dry-run 应被拒绝')
      assert.doesNotThrow(() => validate(logPath(repairedRoot, compression, id)), '修复候选 dry-run 应通过')
    }
  }
  const h = await createHarness({}, { root: join(repairedRoot, compression), ids: FIXTURE_SESSIONS, compression })
  const continuations: { executionId: string; text: string }[] = []
  try {
    // 只读重开就应由 0.2.1 上游迁移；验收用户读到的工具消息。
    // 此处在 0.1.6 下稳定变红，不依赖 scratch 目录或尚未安装的配置服务。
    if (requireV4) {
      const read = await h.read(FIXTURE_SESSIONS[0])
      const result = (read.events as { type: string; data: { message?: { role: string } } }[]).find(e => e.type === 'tool/result')
      assert.equal(result?.data.message?.role, 'tool', '历史 V3 工具结果经真实读盘迁为 V4')
    }

    for (const [index, id] of FIXTURE_SESSIONS.entries()) {
      const { task, room } = await h.room(`历史成员 ${id}`)
      const roomId = room.room_id
      const cold = await h.read(id)
      assert.ok(cold.events.length > 0, '轨迹由真实存储读回')
      const events = cold.events as { type: string; data: Record<string, unknown> }[]
      const anchor = events.filter(e => e.type === 'user/message')[index < 2 ? 1 : 0]!.data['source'] as { rpcId: string }
      const participantId = `fixture-member-${index}`
      const dispatchId = `fixture-dispatch-${index}`
      // 模拟升级前已有的 Core 引用记录；不改会话事件，字段按历史最小形状写入。
      const createdAt = '2026-10-05T10:00:00.000Z'
      const combo = freezeCombo({ executorId: 'codex', model: 'f035-model' }, { adapter: 'Codex' })
      await h.store.put('participants', { participant_id: participantId, room_id: roomId, kind: 'agent', combo_ref: combo.comboRef, state: 'active', joined_at: createdAt })
      await h.store.put('dispatches', {
        dispatch_id: dispatchId, room_id: roomId, task_id: task.task_id, origin: 'user', target_participant_id: participantId,
        combo_snapshot: { combo_ref: combo.comboRef, executor_id: 'codex', model: 'f035-model' }, instruction: '历史派工',
        context_sources: [], adoption: 'pending', state: 'settled', idempotency_key: `history-${index}`, created_at: createdAt, submitted_at: createdAt, settled_at: createdAt,
      })
      await h.store.put('executions', {
        execution_id: anchor.rpcId, dispatch_id: dispatchId, sequence: 1, executor_id: 'codex', runtime_id: 'local', executor_session_id: id,
        observed_state: 'completed', cold_start: false, started_at: createdAt, ended_at: createdAt, last_observed_at: createdAt,
      })
      const answer = accepted(await h.services.projection.executionAnswer({ executionId: anchor.rpcId }))
      assert.equal(answer.kind, 'complete')
      assert.equal(answer.kind === 'complete' ? answer.text : '', ['两个源文件，README 为空壳。', 'pnpm ls 在没有锁文件时报错。', '工作区干净。'][index], '历史回答按 rpcId 读回原正文')
      // A 的最后一轮由离线修复补工具结果，审批记录必须为「未知」。
      if (index === 0) {
        const lastAnchor = events.filter(e => e.type === 'user/message').at(-1)!.data['source'] as { rpcId: string }
        await h.store.put('executions', { ...h.store.get('executions', anchor.rpcId)!, execution_id: lastAnchor.rpcId, sequence: 2, observed_state: 'stopped' })
        const trace = accepted(await h.services.policy.approvalTrace({ executionId: lastAnchor.rpcId }))
        assert.deepEqual(trace.unreadable, [])
        assert.equal(trace.cliHandled.find(c => c.callId === 'a-c4')?.outcome, 'unknown')
      }
      const continued = await h.send(roomId, `continue-${id}`, { participantId })
      const exec = await h.execution(roomId, continued.dispatch_id)
      assert.equal(exec.execution_id, executionIdOf(continued.dispatch_id))
      assert.equal(exec.executor_session_id, id, '续派不能悄悄换新会话')
      assert.equal(h.opened.at(-1)?.resumeSessionId, `cli-${id}`, '接管使用原 CLI 会话标识')
      await h.emit(id, { kind: 'text', delta: `CONTINUED_${id}`, ...stamp })
      await h.emit(id, { kind: 'turn_completed', ...stamp })
      await h.ended(roomId, continued.dispatch_id)
      const continuedAnswer = accepted(await h.services.projection.executionAnswer({ executionId: exec.execution_id }))
      assert.equal(continuedAnswer.kind === 'complete' ? continuedAnswer.text : '', `CONTINUED_${id}`)
      continuations.push({ executionId: exec.execution_id, text: `CONTINUED_${id}` })
      assert.equal(h.store.get('dispatches', dispatchId)?.mode, undefined, '历史 mode 不回填')
    }
    await h.restart()
    for (const id of FIXTURE_SESSIONS) assert.ok((await h.read(id)).events.length > 0, '续派后关闭重开仍可读')
    for (const continuation of continuations) {
      const answer = accepted(await h.services.projection.executionAnswer({ executionId: continuation.executionId }))
      assert.equal(answer.kind === 'complete' ? answer.text : '', continuation.text, '历史接管续写的回答重启后仍可读（#18）')
    }
  } finally { await h.close() }
}

test('J2 基线：none / zstd 修复后的三个 V3 历史成员可读回答、轨迹、审批记录并续接原会话', async () => {
  for (const compression of ['none', 'zstd'] as const) await upgrade(compression, false)
})
test('J2 升级：旧夹具被 dry-run 拒绝、候选通过；none / zstd 历史经 Core 可读可续派', async () => {
  for (const compression of ['none', 'zstd'] as const) await upgrade(compression, true)
})
