/**
 * F011 冒烟（`f011-wind-down.test.ts`）的纯判定：成员在关闭前就结束了——是环境阻塞 / 没拿到在跑窗口（跳过、不计通过），
 * 还是产品失败（判红）。离线回归见 `tests/smoke/f011-smoke-classify.test.ts`（F011-CODE-011）。
 */
import { DEGRADED_FAILURE_CLASSES } from '@qiaozhi/orkest-contracts'

const ENVIRONMENT: ReadonlySet<string> = new Set(DEGRADED_FAILURE_CLASSES)

export type EarlyEnd = { readonly kind: 'skip' | 'fail'; readonly reason: string }

/** 派工已结束时的判定；还没结束返回 undefined。只有环境类失败码跳过，Core 自有码与其它执行失败一律判红。 */
export function earlyEndOf(d: { readonly state: string; readonly failure_code?: string }): EarlyEnd | undefined {
  if (d.state === 'settled') return { kind: 'skip', reason: '成员在关闭前就跑完了：本次没有在跑窗口，跳过，不计为通过' }
  if (d.state !== 'failed') return undefined
  const code = d.failure_code ?? '（无失败码）'
  return d.failure_code !== undefined && ENVIRONMENT.has(d.failure_code)
    ? { kind: 'skip', reason: `成员没跑起来（环境阻塞 ${code}，非产品缺陷）：跳过，不计为通过` }
    : { kind: 'fail', reason: `派工在进入 running 前失败：${code}——不是环境阻塞，按产品失败判红` }
}
