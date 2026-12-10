/**
 * 等待中的已等待秒数（F033 FR-016「等待时说明在做什么」：发起操作的控件写「正在检查执行器… N 秒」）。
 * @module @qiaozhi/orkest-core-ui/client/views/use-elapsed
 */
import { useEffect, useState } from 'react'

export const waitingCopy = (seconds: number): string => `正在检查执行器… ${String(seconds)} 秒`

export function useElapsed(active: boolean): number {
  const [started, setStarted] = useState<number | undefined>()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) { setStarted(undefined); return undefined }
    setStarted(Date.now())
    setNow(Date.now())
    const id = setInterval(() => { setNow(Date.now()) }, 250)
    return () => { clearInterval(id) }
  }, [active])
  return started === undefined ? 0 : Math.max(0, Math.floor((now - started) / 1000))
}
