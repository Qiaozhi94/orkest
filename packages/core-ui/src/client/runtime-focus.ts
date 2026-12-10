/**
 * F046 T021（spec FR-004 / FR-005；design §2 / §5）——运行时焦点标记：「在终端登录」离开 Orkest 前写下，运行时面挂载时取出即清除，
 * 据此切到该执行器 tab、重新检查一次、显示降级或中断提示。只在内存（同 F042 `projectFocus`）：刷新页面即丢失、不补检。
 * @module @qiaozhi/orkest-core-ui/client/runtime-focus
 */

/** 跳转后失败的降级（原因经 `degradeReasonOf(case, detail)` 还原，design §7）；与「用户自行切走」的 `interrupted` 区分。 */
export interface DegradeNotice {
  readonly case: string
  readonly detail?: string
}

export interface RuntimeFocusMark {
  readonly executorId: string
  readonly recheck: boolean
  readonly notice?: DegradeNotice | 'interrupted'
}

let mark: RuntimeFocusMark | undefined
const listeners = new Set<() => void>()

/** 写入即覆盖（同一页面只认最近一次「打开终端」）。 */
export function writeRuntimeFocus(next: RuntimeFocusMark): void {
  mark = next
  for (const l of listeners) l()
}

/** 取出并清除；没有标记为 undefined。 */
export function takeRuntimeFocus(): RuntimeFocusMark | undefined {
  const taken = mark
  mark = undefined
  return taken
}

/** 清掉标记（跳转前降级：标记已写、但没有离开运行时面，F046-CODE-006）。 */
export function clearRuntimeFocus(): void {
  mark = undefined
}

/** 只看不取（运行时面已挂载时，跳转后失败切回运行时页要靠它得知新标记）。 */
export function peekRuntimeFocus(): RuntimeFocusMark | undefined {
  return mark
}

export function subscribeRuntimeFocus(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
