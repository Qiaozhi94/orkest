/**
 * F015-CODE-013 —— 请求序号闸：同一份数据的多路读取（轮询、用户动作后的刷新）共用一个闸，**更早发出、更晚返回**的结果丢弃；
 * 按发出顺序先后返回的都照常落地（较早的那次也比界面上已有的新）。
 * @module @qiaozhi/orkest-artifact/client/latest
 */

export interface LatestGate {
  /** 发出一次请求，拿到它的序号。 */
  issue(): number
  /** 结果返回时问一次：比已落地的都新才落地（同一序号只落地一次）。 */
  accept(seq: number): boolean
  /** `issue` + 等结果 + `accept`：只把未过时的结果（或错误）交出去；返回是否落地。 */
  run<T>(promise: Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void): Promise<boolean>
}

export function createLatestGate(): LatestGate {
  let issued = 0
  let landed = 0
  const gate: LatestGate = {
    issue: () => ++issued,
    accept(seq) {
      if (seq <= landed) return false
      landed = seq
      return true
    },
    async run(promise, apply, fail) {
      const seq = gate.issue()
      try {
        const value = await promise
        if (!gate.accept(seq)) return false
        apply(value)
      } catch (error) {
        if (!gate.accept(seq)) return false
        fail(error)
      }
      return true
    },
  }
  return gate
}
