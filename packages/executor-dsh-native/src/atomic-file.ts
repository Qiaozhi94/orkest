/**
 * 私有 profile 目录里本插件生成的文件（档位补丁、严格档 hook、私有 profile 补丁层、数据根补丁）的写法：
 * 带随机段的临时名写好（0600）再改名——同一毫秒里并发拉起（探测与派工、启动时接管多个成员）写同一文件不得撞名（T017 实测 ENOENT），
 * 正在读它的 dsh 也读不到截断的空文件或半截（dsh 对空补丁直接报错退出；F041-CODE-003）。
 */

import { randomUUID } from 'node:crypto'
import { chmod, readFile, rename, stat, writeFile } from 'node:fs/promises'

/** 原子写（0600）。 */
export async function writeAtomic(path: string, content: string): Promise<void> {
  const temp = `${path}.${String(process.pid)}.${randomUUID()}.tmp`
  await writeFile(temp, content, { mode: 0o600 })
  await chmod(temp, 0o600)
  await rename(temp, path)
}

/**
 * 与现有内容不同才原子重写；相同只把权限收回 0600（不动内容、不换 inode）。
 * @returns 是否重写。
 */
export async function writeAtomicIfChanged(path: string, content: string): Promise<boolean> {
  const current = await readFile(path, 'utf8').catch(() => undefined)
  if (current === content) {
    if (((await stat(path)).mode & 0o777) !== 0o600) await chmod(path, 0o600)
    return false
  }
  await writeAtomic(path, content)
  return true
}
