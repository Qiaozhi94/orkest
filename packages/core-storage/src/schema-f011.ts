/**
 * F011 的两张新表（design §3；DR-003 / DR-006）。新表没有旧记录，必需字段可以 required；
 * 事件细节各项 optional（按 kind 取用）。
 */
import { LIFECYCLE_EVENT_KINDS, ROOM_END_REASONS } from '@qiaozhi/orkest-core-domain'
import { z } from 'zod'

const id = z.string().min(1)
const at = z.string().min(1)
const ids = z.array(id).readonly()
export const revision = z.number().int().min(1)

export const taskGoals = z.object({ id, task_id: id, revision, goal: z.string(), set_at: at })

const lifecycleEventDetail = z.object({
  from: revision.optional(), to: revision.optional(), stopped: ids.optional(), voided: ids.optional(),
  reason: z.enum(ROOM_END_REASONS).optional(), task_id: id.optional(), lifecycle: z.enum(['open', 'closed']).optional(), room_ids: ids.optional(),
})

export const lifecycleEvents = z.object({
  event_id: id, kind: z.enum(LIFECYCLE_EVENT_KINDS), task_id: id.optional(), room_id: id.optional(),
  actor: z.enum(['user', 'system']), at, detail: lifecycleEventDetail,
})
