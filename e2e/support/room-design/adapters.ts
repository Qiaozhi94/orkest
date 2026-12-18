// 设计会话只注册模拟执行器。沿用真实的能力、模型目录、事件和审批接口。
import type { adapterOf } from '../fake-executor/index.ts'

export const models = [
  { id: 'codex', name: 'Codex CLI', model: 'gpt-6.2-sol', effort: 'high' },
  { id: 'claude-code', name: 'Claude Code', model: 'Opus 4.6', effort: 'high' },
  { id: 'opencode', name: 'OpenCode', model: 'glm-5.2', effort: '' },
  { id: 'agy', name: 'Antigravity', model: 'gemini-4-neon', effort: '' },
  { id: 'pi', name: 'Pi Agent', model: 'deepseek-chat', effort: '' },
] as const

export function designAdapters(create: typeof adapterOf) {
  return models.map(({ id, name, model, effort }) => {
    const adapter = create({
      id, models: [model], caps: { resume: true, stream_events: true, approvals: true, approvals_active: true, stop: true },
      reasons: { steer_followup: '示例执行器没有在飞引导', queue_followup: '队列尚未接入' },
      ...(effort && { modelEfforts: { [model]: { efforts: [effort] } } }),
    })
    return { ...adapter, descriptor: { ...adapter.descriptor, displayName: name } }
  })
}
