/**
 * F046 AC-012 / F046-CODE-002——登录弹窗的启动闸（纯逻辑，弹窗只经它启动登录）。
 * 已登录时先停在确认步：`confirm()` 之前 `begin()` 不调 start（不建登录终端、不运行登录命令）——CLI 一启动登录流程就注销现有登录
 * （codex 0.162.1 实测，不可恢复）。未登录 / 登录态读不出 / 没有登录态时直接启动；重新登录不会先注销的执行器（`signsOut = false`，
 * 如 agy，F047 FR-007）也直接启动。只启动一次；`cancel()` 结束已启动或启动中的会话。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/login-launch
 */

export interface Cancellable { cancel(): void | Promise<void> }

export interface LoginLauncher<S extends Cancellable> {
  /** 是否停在「重新登录会先注销」确认步。 */
  readonly confirming: boolean
  confirm(): void
  /** 确认步之前或取消之后返回 undefined（不启动）；否则启动一次并返回同一个 Promise。 */
  begin(): Promise<S> | undefined
  cancel(): Promise<void> | undefined
}

export function createLoginLauncher<S extends Cancellable>(auth: { readonly state: string } | undefined, start: () => Promise<S>, signsOut = true): LoginLauncher<S> {
  let confirming = signsOut && auth?.state === 'signed_in'
  let cancelled = false
  let started: Promise<S> | undefined
  let session: S | undefined
  let closing: Promise<void> | undefined
  return {
    get confirming() { return confirming },
    confirm() { confirming = false },
    begin() {
      if (confirming || cancelled) return undefined
      started ??= start().then(s => {
        session = s
        return s
      })
      return started
    },
    cancel() {
      if (cancelled) return closing
      cancelled = true
      if (started !== undefined) {
        closing = session === undefined
          ? started.then(s => s.cancel(), () => undefined)
          : Promise.resolve(session.cancel())
        // 关闭弹窗时可以后台完成，改用终端时由调用方处理失败。
        void closing.catch(() => {})
      }
      return closing
    },
  }
}
