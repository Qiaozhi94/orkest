/**
 * dsh Agent face 的**形状**（`agent.ts` 的类型面）。
 *
 * 单独成文件只有一个理由：`agent.ts` 要留给行为，类型声明连同它们的「为什么」注释
 * 已经占到近五十行，挤在一起会把「dsh 会静默折叠不合规 face」这种关键注释淹掉
 * （行数门禁 F002-CODE-013 / 022 抓到的就是这一处）。
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityBits, ExecutorEvent } from '@qiaozhi/orkest-contracts'

import type { SessionEventMapper } from './mapping.ts'
import type { ExecutorTelemetry } from './telemetry.ts'
import type { ExecutorSession, TurnOverrides } from './types.ts'

/** dsh Agent 的可观察状态（只有两态，与上游 `AgentStatus` 一致）。 */
export type ExecutorAgentStatus = 'idle' | 'running'

/** dsh `Session` 中本 face 用到的部分。 */
export interface SessionAppendLike {
  readonly id: string
  /** 不可变会话头；持久化绑定时要交给 `sessionPersistence.create(header)`。 */
  readonly header?: unknown
  /**
   * 读取从 `offset` 起的既有事件（dsh `Session.snapshotEvents`）。
   *
   * 持久化绑定必须用它**回填 create() 之前的 seed 事件**：那些事件不经过 live 路由，
   * 不回填会让 writer 的游标对不上（实测 `append seq mismatch: expected 0, got 3`，
   * 结果会话只在磁盘上留下一个 lock 文件）。
   */
  snapshotEvents?(offset: number): readonly unknown[]
  append(type: string, data: unknown, opts?: { surfaceOp?: 'append' }): unknown
}

/** 构造参数。 */
export interface ExecutorAgentOptions {
  readonly routeFollowup?: (message: unknown, overrides?: TurnOverrides, executionId?: string) => Promise<void>
  readonly routeSteer?: (message: unknown) => Promise<void>
  readonly sessionId: string
  readonly session: SessionAppendLike
  /** 铸造 scope 的父上下文（插件 ctx）。 */
  readonly parentCtx: Context
  readonly executor: ExecutorSession
  readonly capabilities: CapabilityBits
  readonly telemetry: ExecutorTelemetry
  readonly mapper: SessionEventMapper
  /** 事件到达时的旁路回调（注册表用它登记审批请求并广播给订阅者）。 */
  readonly onEvent?: (event: ExecutorEvent) => void
  /** 时钟注入（合成事件要打时间戳；测试可给假时钟）。 */
  readonly now?: () => number
  readonly log?: (message: string) => void
  /** 调试级日志（会话撤下后丢弃的迟到写入记在这里，不当成事件泵异常，F052 FR-006）。 */
  readonly debug?: (message: string) => void
  /** F033 FR-012：适配器 dispose 的等待上限（毫秒，缺省 2000）。 */
  readonly disposeTimeoutMs?: number
  /**
   * 让会话日志里已写的事件落盘（F003 T037 ③）。续派时写完锚点 `user/message` 后、把 prompt 交给
   * CLI 之前必须等它 resolve：日志里没有锚点 ⇒ CLI 没收到这一轮，重启对账才能据此判定。
   * 缺省（无持久化的降级 profile）视为 no-op。
   */
  readonly flushLog?: () => Promise<void>
  /**
   * 新一轮开始（F005 T030）：宿主工具调用按它盖「当前轮次」的 executionId。
   * dsh 自己投递的轮次没有 executionId，传 undefined——盖章为空，Core 不受理（DOC-084）。
   */
  /** 返回待定盖章：投递成功 `commit`，被当场拒绝 `undo`（恢复在飞轮次的宿主工具盖章，F005-CODE-002 / 024）。 */
  readonly onTurnBegin?: (executionId: string | undefined) => { commit(): void; undo(): void } | void
}

/** 取消原因（dsh `AgentCancelCause` 的结构最小视图）。 */
export interface CancelCauseLike {
  readonly kind?: 'user' | 'parent' | 'hook' | 'disposed'
}

