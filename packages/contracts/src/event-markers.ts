/**
 * 执行器事件上的两类约定标记（F008；从 `executor-events.ts` 拆出，单文件 ≤ 350 行）：
 * - 本轮实际模型（`orkest/turn-model` raw 事件，开发期决策 D2）；
 * - 工具入参取不到时的标注（FR-004 / FR-005，界面与留痕只用谓词认）。
 */

import type { ExecutorEvent, ExecutorEventDraft } from './executor-events.ts'

/**
 * 本轮实际模型（F008 FR-009 / 开发期决策 D2）：模型由 CLI 自己决定的执行器（zcode：组合模型段是 `CLI_DEFAULT_MODEL`）
 * 在会话建立时按 CLI 回执报一次，之后每当本轮主模型与上一次报告不同再报；须先于该轮第一条 assistant 消息落盘到达。
 * `executor-shared` 的会话映射据此写 assistant 消息的 `source.model`（否则会记成组合占位）。raw 事件不落盘，只改映射器状态；
 * 「本轮模型与会话开始时不同」由 Core 从落盘日志派生（`readExecutionAnswer`），不靠实时流。
 */
export const TURN_MODEL_SOURCE_TYPE = 'orkest/turn-model'

export interface TurnModel {
  /** 本轮实际模型（`<provider>/<model>`，CLI 原样）。 */
  readonly model: string
}

export function turnModelEvent(turnModel: TurnModel): ExecutorEventDraft & { kind: 'raw' } {
  return { kind: 'raw', sourceType: TURN_MODEL_SOURCE_TYPE, payload: Object.freeze({ model: turnModel.model }) }
}

/** 从事件里读本轮实际模型；不是该事件或形状不对 → `undefined`（不猜）。 */
export function turnModelOf(event: ExecutorEvent): TurnModel | undefined {
  if (event.kind !== 'raw' || event.sourceType !== TURN_MODEL_SOURCE_TYPE) return undefined
  const payload = event.payload as { model?: unknown } | null
  if (typeof payload !== 'object' || payload === null || typeof payload.model !== 'string' || payload.model.length === 0) return undefined
  return { model: payload.model }
}

/**
 * 工具入参取不到时 `tool_use.input` 的标注键（F008 FR-004：不显示空对象，标注「入参未提供」）。读时派生（approval-trace）
 * 把只含这个键的入参当作缺失（「入参未记录」），不当成真实入参。写方是适配器、读方是 core-service，故放契约包（#5）。
 */
export const TOOL_INPUT_UNAVAILABLE_KEY = 'orkest_input_unavailable'

/** 入参缺失的标注对象（`{ [TOOL_INPUT_UNAVAILABLE_KEY]: 原因 }`）。 */
export function toolInputUnavailable(reason: string): Readonly<Record<string, string>> {
  return Object.freeze({ [TOOL_INPUT_UNAVAILABLE_KEY]: reason })
}

/** 是不是入参缺失的标注（只含标注键）。 */
export function isToolInputUnavailable(input: unknown): boolean {
  return typeof input === 'object' && input !== null && !Array.isArray(input) && Object.keys(input).length === 1 && TOOL_INPUT_UNAVAILABLE_KEY in input
}

/**
 * F014 T015（spec FR-011）：CLI 在会话启动时报告的**完整**工具清单（Claude 的 init 帧），以原始事件上报，`payload = { tools: string[] }`。
 * 执行器共享层据此把该执行器的工具观测记为「完整清单」；只能从工具调用里看到的执行器没有这条事件。
 */
export const TOOLS_OBSERVED_SOURCE_TYPE = 'orkest/tools-observed'
