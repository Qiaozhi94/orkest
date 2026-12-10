/**
 * 注册前的 agent face 自检（spec FR-005 / AC-004）。
 *
 * 单独成文件不是为了短，而是因为它是**一道闸**：dsh 在命令路径上对不合规的 face 是
 * 静默折叠的（缺 scope → 整条 prompt 变成 `session/agent-busy`，缺 inbox → prompt 命令
 * 准入时抛错），不当场判红就只能等到用户那里才发现。
 */

import { hostScope } from './host-scope.ts'

import type { ExecutorAgent } from './agent.ts'

/**
 * agent face 要求的方法（反向用例据此把缺项判红）。`model` 是带方法的对象（dsh 0.2.2 起必填，F052 FR-005），
 * 它要求的子方法见 {@link REQUIRED_FACE_SUB_METHODS}。
 */
export const REQUIRED_FACE_METHODS = ['followup', 'steer', 'inject', 'send', 'cancel', 'whenIdle', 'runMaintenance', 'model'] as const

/** 不是函数、而是带方法的对象的面成员：逐个子方法核验。 */
export const REQUIRED_FACE_SUB_METHODS: Readonly<Partial<Record<(typeof REQUIRED_FACE_METHODS)[number], readonly string[]>>> = {
  model: ['current', 'select'],
}

/** 自检核验的值成员（与 {@link REQUIRED_FACE_METHODS} 合起来 = 上游 `Agent` 的全部必填键，`agent-face-upstream.test.ts` 对照）。 */
export const REQUIRED_FACE_PROPERTIES = ['id', 'ctx', 'session', 'options', 'inbox', 'status'] as const

/**
 * 注册前自检：face 不合规**当场失败**，而不是等 dsh 在命令路径上静默折叠。
 *
 * 覆盖 spec FR-005 的两个 scenario：缺 scope（`session/agent-busy` 吞错）与
 * 缺 inbox（prompt 命令读 `inbox.nextTurn` 抛错）；F052 FR-005 加 `model`（dsh 0.2.2 必填）。
 * @param agent - 待注册的 agent。
 */
export function assertAgentFace(agent: ExecutorAgent): void {
  if (typeof agent.id !== 'string' || agent.id.length === 0) throw new Error('agent face 不合规：id 为空')
  // 用宿主那份读：自带副本读自己打的标记永远成立，等于没验（BUG-20260929011）。
  if (hostScope().module.scopeOf(agent.ctx) !== agent) {
    throw new Error('agent face 不合规：agent.ctx 的 scope 不是 agent 自己（prompt 命令会被折叠成 session/agent-busy）')
  }
  const inbox = agent.inbox as { nextTurn?: unknown; nextStep?: unknown } | undefined
  if (inbox === undefined || !Array.isArray(inbox.nextTurn) || !Array.isArray(inbox.nextStep)) {
    throw new Error('agent face 不合规：inbox 缺 nextTurn / nextStep（dsh 的 prompt 命令准入前会读它们）')
  }
  if (typeof (agent.session as { append?: unknown } | undefined)?.append !== 'function') throw new Error('agent face 不合规：session 缺 append()')
  if (typeof agent.options !== 'object' || agent.options === null) throw new Error('agent face 不合规：options 不是对象')
  if (agent.status !== 'idle' && agent.status !== 'running') {
    throw new Error(`agent face 不合规：status=${String(agent.status)} 不是 idle|running`)
  }
  for (const method of REQUIRED_FACE_METHODS) {
    const member = (agent as unknown as Record<string, unknown>)[method]
    const subs = REQUIRED_FACE_SUB_METHODS[method]
    if (subs === undefined) {
      if (typeof member !== 'function') throw new Error(`agent face 不合规：缺 ${method}()`)
      continue
    }
    // 缺 `model` 时 dsh 的切模型 / 发图命令是 `undefined.select/current` 的 TypeError，被包成 agent-busy / model-unavailable。
    for (const sub of subs) {
      if (typeof (member as Record<string, unknown> | undefined)?.[sub] !== 'function') throw new Error(`agent face 不合规：缺 ${method}.${sub}()`)
    }
  }
}
