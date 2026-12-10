/**
 * 三类 `item/…/requestApproval` 的识别与**应答形状**（T018 / FR-008）。
 *
 * 三类请求的应答形状不同，这是本文件存在的理由：命令 / 文件改动回 `{ decision }`，
 * 权限申请回 `{ permissions, scope }`。把 `decision` 回给权限请求在 JSON-RPC 层不报错，
 * 但语义是「什么都没授予」——R-001 在 zcode 上踩过同类坑（optionId 当 decision 回，
 * 事件流里却是 deny）。形状取自 codex-cli 0.154.0 的 `generate-json-schema`。
 */

import type { ApprovalKind, ApprovalResponse } from '@qiaozhi/orkest-contracts'

import { asRecord } from './json.ts'

/** 三类审批服务端请求 + 两个兼容旧名（0.154.0 之前的 `execCommandApproval` / `applyPatchApproval`）。 */
const APPROVAL_METHODS = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'execCommandApproval',
  'applyPatchApproval',
])

/** MCP elicitation 也算「agent 向用户要输入」，但本适配器 v0.1 不转交（见 README 的未实测项）。 */
export const MCP_ELICITATION_METHOD = 'mcpServer/elicitation/request'

/** agent 向用户提问的服务端请求（契约第十种 kind 的来源）。 */
export const USER_INPUT_METHOD = 'item/tool/requestUserInput'

/** 服务端请求的分类。 */
export type ServerRequestClass = 'approval' | 'input' | 'elicitation' | 'host_tool' | 'unsupported'

/** 宿主工具调用的反向请求（F005 T005；spike C1 实测：`{ threadId, turnId, callId, tool, arguments }`）。 */
export const HOST_TOOL_CALL_METHOD = 'item/tool/call'

/** 判定一个服务端请求属于哪一类（决定应答形状与事件 kind）。 */
export function classifyServerRequest(method: string): ServerRequestClass {
  if (APPROVAL_METHODS.has(method)) return 'approval'
  if (method === USER_INPUT_METHOD) return 'input'
  if (method === MCP_ELICITATION_METHOD) return 'elicitation'
  if (method === HOST_TOOL_CALL_METHOD) return 'host_tool'
  return 'unsupported'
}

/** 审批请求 → 契约的审批种类。 */
export function approvalKindFor(method: string): ApprovalKind {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'execCommandApproval':
      return 'command_execution'
    case 'item/fileChange/requestApproval':
    case 'applyPatchApproval':
      return 'file_write'
    default:
      return 'other'
  }
}

/**
 * 审批应答 → CLI 要求的帧形状。
 *
 * **三类请求的形状不同**，这正是 T018 的核心：命令 / 文件改动回 `{ decision }`，
 * 权限申请回 `{ permissions, scope }`（把 decision 回给权限请求在协议层不报错，
 * 但语义是「什么都没授予」）。R-001 在 zcode 上踩过同类坑。
 */
export function approvalResultFor(method: string, params: unknown, response: ApprovalResponse): unknown {
  const decision = response.decision === 'allow' ? 'accept' : 'decline'
  if (method === 'item/permissions/requestApproval') {
    // 允许：把请求里要的权限原样授予（turn/session 按调用方给的作用域）；拒绝：什么都不授予。
    if (response.decision === 'deny') return { permissions: {}, scope: 'turn' }
    return {
      permissions: asRecord(asRecord(params).permissions),
      scope: response.scope === 'session' ? 'session' : 'turn',
    }
  }
  if (method === MCP_ELICITATION_METHOD) {
    return { action: response.decision === 'allow' ? 'accept' : 'decline', content: null, _meta: null }
  }
  if (method === USER_INPUT_METHOD) {
    // v0.1 的契约没有「回答提问」的入口（`ApprovalResponse` 只有 allow/deny）。
    // 会话层收到提问后**立即**用这个形状应答（空答案 = 不作答），让 CLI 不悬挂；
    // 事件仍然转交给用户看（检视 F002-CODE-011）。真正的作答入口等契约扩展。
    return { answers: {} }
  }
  return { decision: response.decision === 'allow' && response.scope === 'session' ? 'acceptForSession' : decision }
}
