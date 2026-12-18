import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// 只在隔离的样本进程中覆盖探测值，不更改系统主机名。
if (process.env.ORKEST_VISUAL_RUNTIME === '1') {
  os.hostname = () => 'orkest-demo'
  syncBuiltinESMExports()
}

// 隔离 dsh 的业务日期随夹具步骤推进。Date.now 仍按实际耗时前进，供超时判断。
const epoch = Date.parse(process.env.ORKEST_VISUAL_EPOCH)
if (!Number.isFinite(epoch)) throw new Error('缺少视觉夹具时钟')
const stepPath = join(dirname(process.env.ORKEST_E2E_CONTROL), 'f056-clock-step')
const realNow = Date.now
const started = realNow()
Date.now = () => epoch + (realNow() - started)
let step
let offset = 0
function fixtureTime() {
  let next = 0
  try {
    next = Number(readFileSync(stepPath, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (step !== next) {
    step = next
    offset = 0
  }
  const timestamp = epoch + step * 3000 + offset
  // 保留同一步内写入顺序，秒级文案与替身轮次耗时保持稳定。
  offset = Math.min(offset + 1, 499)
  return timestamp
}
globalThis.Date = new Proxy(Date, {
  construct(target, args) {
    return Reflect.construct(target, args.length === 0 ? [fixtureTime()] : args)
  },
})
