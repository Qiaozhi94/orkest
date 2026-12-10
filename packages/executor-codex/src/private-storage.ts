/** F054 DR-001: inspect path metadata without opening credential or session files. */
import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

const STORAGE_DIRECTORIES = new Set(['sessions', 'archived_sessions', 'log', 'logs'])

export async function metadata(path: string) {
  try { return await lstat(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function launchSignature(home: string, cliPath: string): Promise<string> {
  const paths = [cliPath, join(home, 'auth.json'), join(home, 'config.toml')]
  return JSON.stringify(await Promise.all(paths.map(async path => {
    const item = await metadata(path)
    return [path, item?.dev, item?.ino, item?.size, item?.mtimeMs, item?.ctimeMs]
  })))
}

export function within(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel))
}

export async function checkTarget(path: string, tree = false): Promise<void> {
  const item = await metadata(path)
  if (item === undefined) return
  if (item.uid !== process.getuid?.() || (item.mode & 0o022) !== 0) throw new Error(`Codex 私有路径的所有者或权限不符合要求：${path}`)
  if (item.isDirectory() && tree) {
    for (const child of await readdir(path)) await checkTarget(join(path, child), true)
    return
  }
  if (!item.isFile() || item.nlink !== 1) throw new Error(`Codex 私有路径指向链接或异常文件：${path}`)
}

async function dirIdentity(path: string): Promise<string | undefined> {
  try {
    const item = await lstat(path, { bigint: true })
    return item.isDirectory() ? `${item.dev}:${item.ino}` : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function checkDefaultTree(dir: string, home: string, ancestors: Set<string>, visited: Set<string>): Promise<void> {
  const id = await dirIdentity(dir)
  if (id === undefined) throw new Error(`默认 Codex 账号的状态目录无法核验：${dir}`)
  if (ancestors.has(id)) throw new Error(`默认 Codex 账号的状态目录存在循环链接：${dir}`)
  if (visited.has(id)) return
  ancestors.add(id)
  try {
    for (const child of await readdir(dir, { withFileTypes: true })) {
      if (child.isDirectory() || child.isSymbolicLink()) await checkDefaultTarget(join(dir, child.name), home, true, ancestors, visited)
    }
  } finally {
    ancestors.delete(id)
  }
  visited.add(id)
}

async function checkDefaultTarget(path: string, home: string, tree: boolean, ancestors: Set<string>, visited: Set<string>): Promise<void> {
  const item = await metadata(path)
  if (item === undefined) return
  if (item.isSymbolicLink()) {
    const target = await realpath(path)
    if (within(target, home) || (tree && within(home, target))) throw new Error('默认 Codex 账号的状态文件指向额外账号目录')
    if (tree && (await lstat(target)).isDirectory()) await checkDefaultTree(target, home, ancestors, visited)
    return
  }
  if (tree && item.isDirectory()) await checkDefaultTree(path, home, ancestors, visited)
}

export async function checkDefaultStorage(actual: string, home: string): Promise<void> {
  const rootId = await dirIdentity(actual)
  if (rootId === undefined) return
  const ancestors = new Set<string>([rootId])
  const visited = new Set<string>()
  const targets = await readdir(actual)
  for (const name of targets.filter(name => name === 'auth.json' || STORAGE_DIRECTORIES.has(name) || /\.(?:sqlite|db)(?:-wal|-shm|-journal)?$/u.test(name))) {
    await checkDefaultTarget(join(actual, name), home, STORAGE_DIRECTORIES.has(name), ancestors, visited)
  }
}

export async function checkPrivateStorage(home: string): Promise<void> {
  for (const name of await readdir(home)) {
    if (STORAGE_DIRECTORIES.has(name)) {
      if (!(await lstat(join(home, name))).isDirectory()) throw new Error(`Codex 私有路径不是目录：${name}`)
      await checkTarget(join(home, name), true)
    } else if (/^(?:auth\.json|history\.jsonl|.*\.(?:sqlite|db)(?:-wal|-shm|-journal)?)$/u.test(name)) await checkTarget(join(home, name))
  }
}
