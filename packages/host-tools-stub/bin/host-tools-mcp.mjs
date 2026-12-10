#!/usr/bin/env node
/**
 * 宿主工具的通用 stdio MCP 桩（F005 T006 / design §4、§7）。
 *
 * 由 claude CLI 按 `--mcp-config` 以 `process.execPath` 拉起（Windows 不依赖 shebang），与具体工具无关：
 * 工具定义经环境变量 `ORKEST_HOST_TOOLS`（HostToolSpec[] 的 JSON）传入，F007 / F008 与将来的 elicitation 复用。
 *
 * 只让工具「存在」：真正的参数与判定在宿主侧——CLI 执行 `mcp__orkest__*` 之前先发 `can_use_tool`，
 * 适配器在那里把入参交给 Core。`tools/call` 回中性文本「已提交，等宿主判定」，**不**向模型谎称「已记录」：
 * 走放行旁路时宿主的判定可能是拒绝。
 */
import { createInterface } from 'node:readline'

let tools = []
try {
  const parsed = JSON.parse(process.env.ORKEST_HOST_TOOLS ?? '[]')
  if (Array.isArray(parsed)) tools = parsed.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
} catch {
  tools = []
}

const send = msg => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)

createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return
  let req
  try { req = JSON.parse(line) } catch { return }
  if (req.id === undefined) return // 通知（notifications/initialized 等）不应答
  switch (req.method) {
    case 'initialize':
      send({ id: req.id, result: { protocolVersion: req.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'orkest', version: '0.1.0' } } })
      break
    case 'tools/list':
      send({ id: req.id, result: { tools } })
      break
    case 'tools/call':
      send({ id: req.id, result: { content: [{ type: 'text', text: '已提交，等宿主判定' }] } })
      break
    default:
      send({ id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } })
  }
})
