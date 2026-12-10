/**
 * e2e 读会话日志的助手（从 `resumed-session-persist.spec.ts` 挪出，F052 T025 共用）：dsh 的会话日志按代写
 * `session.v<N>.jsonl[.zstd]`，每个会话目录只读最高一代。测试代码，直接读盘。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** dsh 逐次追加 zstd 帧，`zstdDecompressSync` 只解第一帧：按帧魔数切开逐帧解（切错的位置并入下一段再试）。 */
export function zstdFrames(raw: Buffer): Buffer {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts: number[] = []
  for (let at = raw.indexOf(magic); at !== -1; at = raw.indexOf(magic, at + 1)) starts.push(at)
  const out: Buffer[] = []
  let from = 0
  for (let i = 1; i <= starts.length; i += 1) {
    const to = i < starts.length ? starts[i]! : raw.length
    try {
      out.push(zstdDecompressSync(raw.subarray(starts[from]!, to)))
      from = i
    } catch {
      if (to === raw.length) throw new Error('会话日志的 zstd 帧解不开')
    }
  }
  return Buffer.concat(out)
}

/** 读出 e2e 数据根下每个会话日志的事件（v3 jsonl，可能经 zstd 压缩）。 */
export function sessionLogs(root: string): { file: string; events: { type: string; data?: { id?: string; turn?: number } }[] }[] {
  const logs: { file: string; events: { type: string; data?: { id?: string; turn?: number } }[] }[] = []
  // 每个会话目录只读最高一代（`session.v<N>.jsonl[.zstd]`）：dsh 0.2.1 新建会话直接写 v4，旧会话写方式打开时发布 v4 后继（F035）。
  const walk = (dir: string): void => {
    const generations = readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      if (entry.isDirectory()) { walk(join(dir, entry.name)); return [] }
      const m = /^session\.v(\d+)\.jsonl(\.zstd)?$/u.exec(entry.name)
      return m === null ? [] : [{ name: entry.name, version: Number(m[1]) }]
    })
    const latest = generations.sort((a, b) => b.version - a.version)[0]
    if (latest === undefined) return
    const path = join(dir, latest.name)
    const raw = readFileSync(path)
    const text = (latest.name.endsWith('.zstd') ? zstdFrames(raw) : raw).toString('utf8')
    logs.push({ file: path, events: text.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as never) })
  }
  walk(join(root, 'sessions'))
  return logs
}
