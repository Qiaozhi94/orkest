/**
 * F007 T103 [TEST] 旅程 J3（US-002、AC-003）：重启后接管同一个 OpenCode 会话。
 *
 * 步骤断言：所有权记录带 cliSessionId 与 workspace；重启后续派经 `session/resume` 接管（带记录的 cwd 与宿主工具桩），
 * 接管本身不产生时间线条目、不重放；agent 不声明 resume 时退回 `session/load`，重放整段丢弃、日志轮次数不变；
 * 记录缺 cliSessionId 或（ACP）缺 workspace 时接管明确失败且不拉进程。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { INIT } from './j3-fixtures.ts'
import { SESSION_ID, createF007Harness, dispatchTo, executionOf, openRoom, turnsOf, waitFor } from './harness.ts'
import type { F007Harness } from './harness.ts'

/** 派一轮并答完，返回会话 id。 */
async function firstTurn(h: F007Harness, roomId: string): Promise<string> {
  const d1 = await dispatchTo(h, roomId, 'm-1', 'discuss')
  const sessionId = executionOf(h, d1).executor_session_id
  const proc = h.proc(0)
  await waitFor(() => proc.requests('session/prompt').length === 1)
  proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '记住：ORKEST_RESUME_TOKEN' } })
  proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
  await waitFor(() => h.core.projection.executionsOf(d1).at(-1)?.observed_state === 'completed')
  return sessionId
}

test('J3 resume 接管：记录的 cliSessionId + workspace；接管零时间线条目；续派答复进同一会话', async () => {
  let h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    const sessionId = await firstTurn(h, roomId)
    await waitFor(() => h.owned.records.get(sessionId)?.cliSessionId === SESSION_ID)
    // F043：无项目新任务的工作目录是它的草稿目录（夹具根 /scratch）。
    const workspace = h.store.list('tasks').find(t => t.scratch_path !== undefined)?.scratch_path
    assert.ok(workspace?.startsWith('/scratch/task-'), '任务记下了草稿目录')
    assert.equal(h.owned.records.get(sessionId)?.workspace, workspace, '所有权记录带启动时的工作目录')
    const turnsBefore = turnsOf(h, sessionId)

    h = await h.restart()
    const d2 = await dispatchTo(h, roomId, 'm-2', 'discuss')
    assert.equal(executionOf(h, d2).executor_session_id, sessionId, '续用同一会话（经接管）')
    const proc = h.proc(0)
    await waitFor(() => proc.requests('session/resume').length === 1)
    const resume = proc.requests('session/resume')[0]!.params as { sessionId: string; cwd: string; mcpServers: { name: string }[] }
    assert.deepEqual([resume.sessionId, resume.cwd], [SESSION_ID, workspace], '以记录的 cliSessionId 与 workspace 接管')
    assert.deepEqual(resume.mcpServers.map(s => s.name), ['orkest'], '接管重带宿主工具桩')
    assert.equal(proc.requests('session/load').length, 0)
    assert.equal(proc.requests('session/new').length, 0, '不新起会话')
    await waitFor(() => proc.requests('session/prompt').length === 1)
    assert.equal(turnsOf(h, sessionId), turnsBefore + 1, '接管本身不产生轮次，只多了续派这一轮')
    proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ORKEST_RESUME_TOKEN' } })
    proc.respond('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })
    await waitFor(() => h.core.projection.executionsOf(d2).at(-1)?.observed_state === 'completed')
    const answer = await h.core.projection.executionAnswer(executionOf(h, d2).execution_id)
    assert.match(answer.kind === 'complete' ? answer.text : '', /ORKEST_RESUME_TOKEN/u)
  } finally {
    await h.close()
  }
})

test('J3 load 兜底：agent 不声明 resume → session/load，回执前的重放整段丢弃，日志轮次数不变', async () => {
  let h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    const sessionId = await firstTurn(h, roomId)
    await waitFor(() => h.owned.records.get(sessionId)?.cliSessionId === SESSION_ID)
    const turnsBefore = turnsOf(h, sessionId)
    const logBefore = JSON.stringify(h.logs.get(sessionId))

    h = await h.restart(runner => {
      const stub = runner.onSpawn
      runner.onSpawn = proc => {
        stub(proc)
        proc.handlers.set('initialize', () => INIT.withoutResume)
        proc.handlers.set('session/load', async () => {
          proc.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'OLD_PROMPT' } })
          proc.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'OLD_THOUGHT' } })
          proc.update({ sessionUpdate: 'tool_call', toolCallId: 'call_old', title: 'bash', kind: 'execute', status: 'pending' })
          proc.update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_old', status: 'completed' })
          proc.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD_ANSWER' } })
          await new Promise(res => setTimeout(res, 10))
          return { configOptions: INIT.configOptions }
        })
      }
    })
    const d2 = await dispatchTo(h, roomId, 'm-2', 'discuss')
    const proc = h.proc(0)
    await waitFor(() => proc.requests('session/prompt').length === 1)
    assert.equal(proc.requests('session/load').length, 1)
    assert.equal(proc.requests('session/resume').length, 0)
    assert.equal(turnsOf(h, sessionId), turnsBefore + 1, '重放不进日志，只多了续派这一轮')
    const appended = JSON.stringify(h.logs.get(sessionId)).slice(logBefore.length - 1)
    for (const old of ['OLD_PROMPT', 'OLD_THOUGHT', 'OLD_ANSWER', 'call_old']) assert.ok(!appended.includes(old), `重放的 ${old} 不得写进日志`)
    assert.equal(executionOf(h, d2).executor_session_id, sessionId)
  } finally {
    await h.close()
  }
})

test('J3 缺 cliSessionId / 缺 workspace：接管明确失败且不拉进程', async () => {
  const h = await createF007Harness()
  try {
    await h.owned.upsert({ sessionId: 'opencode:no-cli', executorId: 'opencode', runtimeId: 'local', workspace: '/repo', state: 'registered', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 })
    await h.owned.upsert({ sessionId: 'opencode:no-ws', executorId: 'opencode', runtimeId: 'local', cliSessionId: SESSION_ID, state: 'registered', schemaVersion: 1, createdAt: 1, lastObservedAt: 1 })
    const spawnsBefore = h.runner.spawns.length
    await assert.rejects(h.registry.takeover('opencode:no-cli'), /cliSessionId/u)
    await assert.rejects(h.registry.takeover('opencode:no-ws'), /workspace/u)
    assert.equal(h.runner.spawns.length, spawnsBefore, '两种失败都不拉起进程')
    assert.equal(h.registry.hostToolsOf('opencode:no-ws'), undefined)
  } finally {
    await h.close()
  }
})

test('J3 真实握手时延（initialize 约 3s，这里 200ms）：接管后立刻续派，续派等握手完成再发 prompt，不被 not_ready 拒绝', async () => {
  let h = await createF007Harness()
  try {
    const { roomId } = await openRoom(h)
    const sessionId = await firstTurn(h, roomId)
    await waitFor(() => h.owned.records.get(sessionId)?.cliSessionId === SESSION_ID)
    h = await h.restart(runner => {
      const stub = runner.onSpawn
      runner.onSpawn = proc => {
        stub(proc)
        const init = proc.handlers.get('initialize')!
        proc.handlers.set('initialize', async message => { await new Promise(res => setTimeout(res, 200)); return init(message) })
      }
    })
    const d2 = await dispatchTo(h, roomId, 'm-2', 'discuss')
    await waitFor(() => h.core.projection.executionsOf(d2).length > 0 || h.core.projection.dispatchesOf(roomId).find(d => d.dispatch_id === d2)?.state === 'failed', 3000)
    const dispatch = h.core.projection.dispatchesOf(roomId).find(d => d.dispatch_id === d2)
    assert.notEqual(dispatch?.state, 'failed', `续派不应失败：${JSON.stringify({ state: dispatch?.state, code: dispatch?.failure_code })}`)
    const proc = h.proc(0)
    await waitFor(() => proc.requests('session/prompt').length === 1, 3000)
    assert.equal(executionOf(h, d2).executor_session_id, sessionId)
  } finally {
    await h.close()
  }
})
