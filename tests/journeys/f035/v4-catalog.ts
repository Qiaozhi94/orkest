/**
 * J2 的读盘支撑：读 JSONL 代文件的物理行（含多帧 zstd），并用 0.2.1 的格式 catalog 逐行严格解码。
 * 取自 F035 的一次性修复工具 `tools/session-repair/`（`frames.ts` / `dry-run.ts` 的 `loadValidator`），工具随 F035 收口退役，
 * 旅程只保留验收要用的这两段。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const CATALOG = '@deepseek-ai/dsh-session-format-catalog'

/**
 * 逐帧解压多帧 zstd：后端每次追加写一帧，`zstdDecompressSync` 只解第一帧，所以按 RFC 8878 §3.1 的帧头与块头逐帧切分
 * （不扫魔数：压缩数据里可能出现同样的字节）。
 * @param buf - 整个文件内容。
 */
function decompressFrames(buf: Buffer): Buffer {
  const out: Buffer[] = []
  let pos = 0
  while (pos < buf.length) {
    const start = pos
    const magic = buf.readUInt32LE(pos)
    if ((magic & 0xfffffff0) === 0x184d2a50) {
      pos += 8 + buf.readUInt32LE(pos + 4)
      continue
    }
    if (magic !== 0xfd2fb528) throw new Error(`偏移 ${pos} 处不是 zstd 帧`)
    const fhd = buf[pos + 4]!
    const single = (fhd >> 5) & 1
    pos += 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3]! + [single, 2, 4, 8][fhd >> 6]!
    for (let last = 0; !last;) {
      const header = buf.readUIntLE(pos, 3)
      last = header & 1
      pos += 3 + (((header >> 1) & 3) === 1 ? 1 : header >> 3)
    }
    if ((fhd >> 2) & 1) pos += 4
    out.push(zstdDecompressSync(buf.subarray(start, pos)))
  }
  return Buffer.concat(out)
}

/**
 * 读出代文件的全部物理行（JSON 解析后，未解码区间编码）。
 * @param path - `session.vN.jsonl` 或 `.jsonl.zstd`。
 */
export function readPhysicalRows(path: string): unknown[] {
  const raw = readFileSync(path)
  const text = path.includes('.jsonl.zstd') ? decompressFrames(raw).toString('utf8') : raw.toString('utf8')
  return text.trim().split('\n').map(line => JSON.parse(line) as unknown)
}

/**
 * 用 0.2.1 读盘的真实路径校验一个代文件：`createRestore(header, { recovery: 'strict', validation: 'current' })` 逐行 `decodeRow` 后
 * `finish()`（含 V3 → V4 迁移与生命周期关系校验）；不通过时抛错。
 * @param dir - 能解析到 catalog 的包目录。
 */
export async function loadValidator(dir: string): Promise<(path: string) => void> {
  const require = createRequire(join(dir, 'package.json'))
  const catalog = await import(pathToFileURL(require.resolve(CATALOG)).href) as {
    createSessionFormatCatalogWithChildren(children: readonly unknown[]): {
      createRestore(header: unknown, options: { recovery: 'strict'; validation: 'current' }): { decodeRow(row: unknown): void; finish(): unknown }
    }
  }
  return path => {
    const [header, ...rows] = readPhysicalRows(path)
    const restore = catalog.createSessionFormatCatalogWithChildren([]).createRestore(header, { recovery: 'strict', validation: 'current' })
    for (const row of rows) restore.decodeRow(row)
    restore.finish()
  }
}
