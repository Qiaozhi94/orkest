/**
 * 协议层测试台：假 agent 进程 + `AcpSession`，事件后台收集。
 */
import { after } from 'node:test'

import type { ExecutorEvent } from '@qiaozhi/orkest-contracts'

import { AcpSession } from '../../src/session.ts'
import type { AcpSessionOptions } from '../../src/session.ts'
import { FakeAcpProcess, drain, waitFor } from './fake-agent.ts'

export const DISPLAY = 'FakeAgent'
export const PERSISTENT = 'FakeAgent 不支持总是允许：Orkest 需要记录每一次批准'

/** 本文件开过的会话：测试文件结束时统一释放（否则进程与计时器挂住测试进程）。 */
const opened: AcpSession[] = []
after(async () => { await Promise.all(opened.map(s => s.dispose())) })

export interface Harness {
  readonly proc: FakeAcpProcess
  readonly session: AcpSession
  readonly events: ExecutorEvent[]
  /** 等到出现某种事件。 */
  until(check: (e: ExecutorEvent) => boolean, timeoutMs?: number): Promise<ExecutorEvent>
  statuses(): string[]
}

export function openSession(options: Partial<AcpSessionOptions> & { readonly configure?: (proc: FakeAcpProcess) => void } = {}): Harness {
  const proc = new FakeAcpProcess()
  options.configure?.(proc)
  const session = new AcpSession({
    executorId: 'fake-acp',
    process: proc,
    workspace: '/work/space',
    prompt: 'hello',
    displayName: DISPLAY,
    persistentApprovalUnavailable: PERSISTENT,
    redact: [],
    ...options,
  })
  const events = drain(session.events)
  opened.push(session)
  void session.start()
  return {
    proc,
    session,
    events,
    async until(check, timeoutMs = 3000) {
      await waitFor(() => events.some(check), timeoutMs)
      return events.find(check) as ExecutorEvent
    },
    statuses: () => events.filter(e => e.kind === 'status').map(e => (e as { state: string }).state),
  }
}

/** 开会话并等首轮 prompt 发出。 */
export async function openRunning(options: Parameters<typeof openSession>[0] = {}): Promise<Harness> {
  const h = openSession(options)
  await waitFor(() => h.proc.requests('session/prompt').length === 1)
  return h
}
