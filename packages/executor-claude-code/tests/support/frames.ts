/**
 * 真实帧样本夹具（T020–T022）。
 *
 * 形状取自两处**实测**来源，自己重写（不复制 spike 文件）：
 * - F001 落盘的 `tests/acceptance/f001/fixtures/claude-session-c-append.jsonl`
 *   （claude 2.1.274 的原生帧：`system:init` / `assistant` content block / `user.tool_result` /
 *   `result` / `rate_limit_event` / `control_request{can_use_tool}`）；
 * - `docs/decisions/0009-*.md` 修订记录：`initialize` 控制帧、`interrupt` 回执、缺
 *   `--permission-prompt-tool stdio` 时的静默自动拒绝、`aborted_streaming` 停止终态。
 *
 * 每条都是**新造对象**，测试可以随便改而不互相污染。
 */

/** CLI 侧会话 id（形状同实测：uuid）。 */
export const SESSION_ID = 'cc4e40d5-eaf5-44c6-895a-50c5da82e49a'

/** `system:init`：首条 user 消息之后出现，是 session_id 的来源。 */
export function systemInit(sessionId: string = SESSION_ID, tools: readonly string[] = ['Bash', 'Read', 'Write', 'Edit']): Record<string, unknown> {
  return {
    type: 'system',
    subtype: 'init',
    cwd: '/tmp/orkest-claude-work',
    session_id: sessionId,
    tools: [...tools],
    model: 'claude-sonnet-4-5-20250929',
    permissionMode: 'default',
    apiKeySource: 'none',
  }
}

/** assistant 消息：text + thinking + tool_use 三种 content block。 */
export function assistantBlocks(): Record<string, unknown> {
  return {
    type: 'assistant',
    session_id: SESSION_ID,
    message: {
      id: 'msg_01ABC',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5-20250929',
      content: [
        { type: 'thinking', thinking: '先看目录结构', signature: 'sig-1' },
        { type: 'text', text: 'PONG' },
        { type: 'tool_use', id: 'toolu_013GDouQ52A1CNS7hezVD2Lc', name: 'Bash', input: { command: 'echo hi' } },
      ],
      usage: { input_tokens: 10, output_tokens: 59 },
    },
  }
}

/** tool_result 帧：CLI 把工具结果作为 user 消息回灌。 */
export function toolResultFrame(toolUseId = 'toolu_013GDouQ52A1CNS7hezVD2Lc'): Record<string, unknown> {
  return {
    type: 'user',
    session_id: SESSION_ID,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'hi', is_error: false }],
    },
  }
}

/** 正常轮次结束：`result` 带 usage。 */
export function resultFrame(): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1234,
    duration_api_ms: 1000,
    num_turns: 1,
    result: 'PONG',
    session_id: SESSION_ID,
    total_cost_usd: 0.01,
    usage: {
      input_tokens: 10,
      output_tokens: 59,
      cache_read_input_tokens: 20_000,
      cache_creation_input_tokens: 1000,
    },
  }
}

/** 停止终态：`interrupt` 之后 CLI 回的 result（terminal_reason=aborted_streaming）。 */
export function abortedResultFrame(): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    terminal_reason: 'aborted_streaming',
    duration_ms: 21_000,
    num_turns: 1,
    result: 'Request interrupted by user',
    session_id: SESSION_ID,
    usage: { input_tokens: 8, output_tokens: 12 },
  }
}

/** 反向审批请求：CLI 问宿主能不能用某个工具（需 `--permission-prompt-tool stdio`）。 */
export function canUseToolRequest(
  requestId = 'req-approval-1',
  input: unknown = { file_path: '/tmp/orkest-claude-work/proof.txt', content: 'HELLO' },
): Record<string, unknown> {
  return {
    type: 'control_request',
    request_id: requestId,
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Write',
      display_name: 'Write',
      input,
      description: 'proof.txt',
      permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      tool_use_id: 'toolu_013GDouQ52A1CNS7hezVD2Lc',
    },
  }
}

/** 本机额度帧（运行中偶发；实测形状见 F001 夹具）。 */
export function rateLimitEvent(): Record<string, unknown> {
  return {
    type: 'rate_limit_event',
    session_id: SESSION_ID,
    rate_limit_info: {
      status: 'allowed',
      resetsAt: 1_789_681_800,
      rateLimitType: 'five_hour',
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: 0.05, resetsAt: 1_789_681_800 },
        seven_day: { utilization: 0.17, resetsAt: 1_790_218_800 },
      },
    },
  }
}

/** 部分消息帧（`--include-partial-messages` 才会出现；本适配器不开启，但映射必须兜住）。 */
export function streamEventDelta(text: string): Record<string, unknown> {
  return {
    type: 'stream_event',
    session_id: SESSION_ID,
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  }
}
