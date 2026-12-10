/**
 * F038（DR-003 / NFR-004；CODE-009）—— 新建页草稿的本机记忆：按入口各存一份（新建任务 / 独立会话 / 任务内会话），
 * 切走再回来不丢；发送成功后清掉；读写失败按空草稿，不影响功能。纯函数（存储由调用方注入，node 单测覆盖）。
 * @module @qiaozhi/orkest-core-ui/client/views/new-entry/new-entry-draft
 */
import type { NewEntryContext } from './new-entry-model.ts'

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** 草稿键：任务页 `new-task`、独立会话 `solo`、任务内会话 `in-task:<taskId>`（各任务各一份）。 */
export const draftKeyOf = (context: NewEntryContext): string => `orkest:new-entry:${context.kind === 'task' ? 'new-task' : context.taskId === undefined ? 'solo' : `in-task:${context.taskId}`}`

/** 读草稿；没有 / 存储不可用 / 抛错 / 值不是字符串 → 空草稿。 */
export function readDraft(storage: DraftStorage | undefined, context: NewEntryContext): string {
  try {
    const value: unknown = storage?.getItem(draftKeyOf(context))
    return typeof value === 'string' ? value : ''
  } catch { return '' }
}

/** 写草稿；空文本 = 清掉。写失败只影响下次打开。 */
export function writeDraft(storage: DraftStorage | undefined, context: NewEntryContext, text: string): void {
  try {
    if (storage === undefined) return
    if (text.length === 0) storage.removeItem(draftKeyOf(context))
    else storage.setItem(draftKeyOf(context), text)
  } catch { /* 记不住只影响下次打开 */ }
}
