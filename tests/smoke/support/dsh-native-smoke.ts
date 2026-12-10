/**
 * F041 T024 / T025 冒烟夹具：读 e2e 数据根里的镜像会话日志（zstd 逐帧），按执行取锚点轮的工具调用（与 Core `readExecutionCalls` 同一
 * 库函数 `anchorTurnCalls`），供命令证据形态在真实 dsh 上复核。测试代码。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** dsh 逐次追加 zstd 帧，`zstdDecompressSync` 只解第一帧：按帧魔数切开逐帧解（与 e2e/resumed-session-persist.spec 同法）。 */
function zstdFrames(raw: Buffer): Buffer {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts: number[] = []
  for (let at = raw.indexOf(magic); at !== -1; at = raw.indexOf(magic, at + 1)) starts.push(at)
  const out: Buffer[] = []
  let from = 0
  for (let i = 1; i <= starts.length; i += 1) {
    const to = i < starts.length ? starts[i] as number : raw.length
    try {
      out.push(zstdDecompressSync(raw.subarray(starts[from] as number, to)))
      from = i
    } catch {
      if (to === raw.length) throw new Error('会话日志的 zstd 帧解不开')
    }
  }
  return Buffer.concat(out)
}

/** 某个会话 id 的事件（取最高一代日志）。 */
export function sessionEvents(root: string, sessionId: string): unknown[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (e.name === sessionId) found.push(join(dir, e.name)); else walk(join(dir, e.name)) }
    }
  }
  walk(join(root, 'sessions'))
  const dir = found[0]
  if (dir === undefined) throw new Error(`找不到会话 ${sessionId} 的日志`)
  const latest = readdirSync(dir).map(n => /^session\.v(\d+)\.jsonl(\.zstd)?$/u.exec(n)).filter(m => m !== null).sort((a, b) => Number(b[1]) - Number(a[1]))[0]
  if (latest === undefined) throw new Error(`会话 ${sessionId} 没有日志文件`)
  const raw = readFileSync(join(dir, latest[0]))
  const text = (latest[0].endsWith('.zstd') ? zstdFrames(raw) : raw).toString('utf8')
  return text.split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as unknown)
}
