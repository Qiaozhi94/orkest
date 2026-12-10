/**
 * 一次性封闭执行（F005 T031 / design §4「封闭执行的生命周期」、DQ-014 / DQ-024）。
 *
 * 与 `session-lifecycle` 并列的独立路径：**不**建 dsh 会话、**不**绑会话日志、**不**登记所有权，
 * 因而不进激活 claim、重启接管与 F003 启动对账。进程由适配器经 `ctx.subprocess` 拉起（静默失效清单 #1）。
 *
 * 结算：首个轮次终态 → completed；超时 → timeout；封闭建立 / 核验失败或运行期越界 → sealed_failed
 * （不降级为未封闭执行）；进程先退出或其它错误 → interrupted。无论哪种，都先释放进程、再删临时 cwd
 * （Claude 退出时仍会写盘，提前删会被重建——探针实测）。
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SEALED_VIOLATION_CODE, type HostToolVerdict, type SealedRunOutcome, type SealedRunRequest } from '@qiaozhi/orkest-contracts'

import type { ExecutorAdapter, ExecutorSession } from './types.ts'

const CALL_FAILED: HostToolVerdict = Object.freeze({ ok: false, text: '宿主处理该工具时出错，本次调用未被记录' })

export async function runSealed(
  adapter: ExecutorAdapter | undefined,
  request: SealedRunRequest,
  log?: (message: string) => void,
): Promise<SealedRunOutcome> {
  if (adapter?.openSealed === undefined) {
    return { ended: 'sealed_failed', reason: `执行器 ${request.executorId} 不支持封闭形态` }
  }
  // 同一截止时刻包住「建立 + 首轮」（F005-CODE-010）：Codex 的建立阶段有握手 / config/read / thread/start / mcpServerStatus
  // 几步，各自超时累加最坏可达数分钟，只给 settle 计时等于承诺的 60 秒不成立。
  const deadline = Date.now() + request.timeoutMs
  const workspace = await mkdtemp(join(tmpdir(), 'orkest-sealed-'))
  const cleanupWorkspace = (): Promise<void> => rm(workspace, { recursive: true, force: true }).catch((error: unknown) => {
    log?.(`[orkest] 删除封闭执行的临时目录失败（${workspace}）：${String(error)}`)
  })
  let seq = 0
  const opening = adapter.openSealed({
    workspace,
    prompt: request.prompt,
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.effort === undefined ? {} : { effort: request.effort }),
    ...(request.configId === undefined ? {} : { configId: request.configId }),
    hostTools: request.hostTools,
    onHostToolCall: async call => {
      seq += 1
      try {
        return await request.onHostToolCall({ ...call, callSeq: seq })
      } catch (error) {
        log?.(`[orkest] 封闭执行的宿主工具 ${call.toolName} 处理失败：${String(error)}`)
        return CALL_FAILED
      }
    },
  })
  let opened: { readonly session: ExecutorSession } | { readonly failed: string } | 'timeout'
  let openTimer: ReturnType<typeof setTimeout> | undefined
  try {
    opened = await Promise.race([
      opening.then(session => ({ session }), (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) })),
      new Promise<'timeout'>(resolve => { openTimer = setTimeout(() => { resolve('timeout') }, Math.max(0, deadline - Date.now())) }),
    ])
  } finally {
    clearTimeout(openTimer)
  }
  if (opened === 'timeout') {
    // 建立还没完成就到点：先回结论，迟到返回的会话随后释放，临时 cwd 在它释放之后再删（进程还在用它）。
    void opening.then(async session => { await session.dispose().catch(() => undefined) }, () => undefined).finally(() => { void cleanupWorkspace() })
    return { ended: 'timeout', reason: `${String(request.timeoutMs)} ms 内封闭执行没有建立完成` }
  }
  if ('failed' in opened) {
    await cleanupWorkspace()
    return { ended: 'sealed_failed', reason: opened.failed }
  }
  const session = opened.session
  try {
    const cliSessionRef = session.sessionRef.sessionId
    const settled = await settle(session, Math.max(0, deadline - Date.now()))
    return { ...settled, ...(cliSessionRef === '' ? {} : { cliSessionRef }) }
  } finally {
    try {
      await session.dispose()
    } catch (error) {
      log?.(`[orkest] 封闭执行释放进程失败：${String(error)}`)
    }
    await cleanupWorkspace()
  }
}

/** 读事件直到首轮终态 / 越界 / 进程退出，或超时。 */
async function settle(session: ExecutorSession, timeoutMs: number): Promise<Omit<SealedRunOutcome, 'cliSessionRef'>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<Omit<SealedRunOutcome, 'cliSessionRef'>>(resolve => {
    timer = setTimeout(() => { resolve({ ended: 'timeout', reason: `${String(timeoutMs)} ms 内没有结束` }) }, timeoutMs)
  })
  const watch = (async (): Promise<Omit<SealedRunOutcome, 'cliSessionRef'>> => {
    for await (const event of session.events) {
      if (event.kind === 'turn_completed') return { ended: 'completed' }
      if (event.kind === 'error') {
        return event.code === SEALED_VIOLATION_CODE
          ? { ended: 'sealed_failed', reason: event.message }
          : { ended: 'interrupted', reason: event.message }
      }
    }
    return { ended: 'interrupted', reason: '进程在轮次结束前退出' }
  })()
  try {
    return await Promise.race([watch, timeout])
  } finally {
    clearTimeout(timer)
  }
}
