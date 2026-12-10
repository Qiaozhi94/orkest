/**
 * dsh V4 读盘生命周期关系校验的测试复刻（BUG-20261005005）。
 *
 * 规则逐条取自上游 tag `dsh-v0.2.1-alpha.1` 的 `packages/session/session-format-v3-to-v4/src/relationships.ts`
 * （`accept()` / `tool()` / `closeTools()`），只复刻 Orkest 会写的事件类型；0.1.6 环境拿不到真校验器，
 * 真实 dry-run 由 F035 T003 用 npm 上的 `@deepseek-ai/dsh-session-format-v3-to-v4@0.2.1-alpha.1` 完成。
 * 违反任一条即抛错，错误文本沿用上游措辞，便于对照。
 */

interface Ev { readonly type: string; readonly data: unknown; readonly surfaceOp?: unknown }
type Obj = Record<string, unknown>

/**
 * 按 V4 关系校验一串 Orkest 写入的会话事件。
 * @param events - `SessionEventMapper` 产出的事件（按 append 顺序）。
 * @throws Error 关系不成立时。
 */
export function assertV4Lifecycle(events: readonly Ev[]): void {
  let turn: number | null = null
  let step: number | null = null
  let nextTurn = 1
  let nextStep = 1
  const tools = new Map<string, { name: unknown; arguments: unknown; started: boolean }>()
  const requireStep = (type: string, d: Obj): void => {
    if (turn === null || step === null || d['turn'] !== turn || d['step'] !== step) throw new Error(`${type} does not match an open turn and step`)
  }
  const closeTools = (type: string): void => {
    if (tools.size !== 0) throw new Error(`${type} leaves unresolved tool call ${String(tools.keys().next().value)}`)
  }
  for (const event of events) {
    const d = event.data as Obj
    switch (event.type) {
      case 'turn/start':
        if (turn !== null || d['turn'] !== nextTurn) throw new Error('turn/start does not open the expected turn')
        turn = nextTurn
        nextStep = 1
        tools.clear()
        break
      case 'turn/end':
        if (turn === null || d['turn'] !== turn || step !== null) throw new Error('turn/end does not match the open turn with no open step')
        closeTools(event.type)
        turn = null
        nextTurn += 1
        break
      case 'step/start':
        if (turn === null || d['turn'] !== turn || step !== null || d['step'] !== nextStep) throw new Error('step/start does not match the open turn and next step')
        step = nextStep
        break
      case 'step/end':
        requireStep(event.type, d)
        closeTools(event.type)
        step = null
        nextStep += 1
        break
      case 'assistant/message': {
        requireStep(event.type, d)
        for (const block of ((d['message'] as Obj)['content'] as Obj[])) {
          if (block['type'] !== 'tool-call') continue
          const id = String(block['id'])
          if (tools.has(id)) throw new Error(`assistant/message repeats advertised tool call ${id}`)
          tools.set(id, { name: block['name'], arguments: block['arguments'], started: false })
        }
        break
      }
      case 'tool/call': {
        requireStep(event.type, d)
        const id = String(d['callId'])
        const pending = tools.get(id)
        if (pending === undefined) throw new Error(`tool/call ${id} has no advertised tool lifecycle`)
        if (pending.started || pending.name !== d['name'] || pending.arguments !== d['arguments']) throw new Error(`tool/call ${id} does not match one advertised tool call`)
        pending.started = true
        break
      }
      case 'tool/result': {
        requireStep(event.type, d)
        // V3 形状：callId 在 source / tool-result 块里（V4 迁移后提升为 message.toolCallId）。
        const id = String(((d['message'] as Obj)['source'] as Obj)['callId'])
        const pending = tools.get(id)
        if (pending === undefined) throw new Error(`tool/result ${id} has no advertised tool lifecycle`)
        if (!pending.started) throw new Error(`tool/result ${id} is not the exact TOOL_NOT_STARTED repair`)
        tools.delete(id)
        break
      }
      default:
        break
    }
  }
}
