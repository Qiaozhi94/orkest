/** Start entry points schedule a summary for the initial submission, including an idempotent retry. */
import type { StartRoomInput, StartTaskInput } from './types.ts'
import type { CoreFacade } from './wiring-types.ts'
import { startTask } from './start-task.ts'

export async function startRoomWithTitle(core: CoreFacade, input: StartRoomInput) {
  const result = await core.lifecycle.startRoom(input)
  if (input.taskId === undefined && 'room' in result && result.send.ok) void core.summarizeTitle?.('room', result.room.room_id, input.body).catch(() => undefined)
  return result
}

export async function startTaskWithTitle(core: CoreFacade, input: StartTaskInput) {
  const result = await startTask({ tasks: core.tasks, dispatch: core.dispatch }, input)
  if (result.ok) void core.summarizeTitle?.('task', result.task.task_id, input.goal).catch(() => undefined)
  return result
}
