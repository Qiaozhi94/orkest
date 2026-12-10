/**
 * F041-CODE-003（代码检视 Round 1）—— 数据根补丁（`orkest-data-roots.patch.yml`）的写入与档位补丁同法：
 * 内容相同不重写；不同则带随机段的临时名写好再改名（原子替换）。每次探测 / 拉起都会调 `ensureMemberProfile`，启动时多个成员
 * 同时接管、探测与派工并发时，另一个正在拉起的 dsh 正读这个文件——截断再写会让它读到空文件或半截（dsh 对空补丁直接报错退出）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dataRootsPatchOf, ensureMemberProfile, memberPathsOf } from '../src/index.ts'
import type { MemberProfilePaths } from '../src/index.ts'
import { dshSandbox } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const boxes: DshSandbox[] = []
after(() => { for (const b of boxes) b.cleanup() })

const ENTRY = { node: '/usr/bin/node', bin: '/nonexistent/bin.js' }
const NO_RUN = async (): Promise<never> => { throw new Error('私有 profile 已存在，不该再跑 dsh') }

/** 已建好的私有 profile（只放 package.json，不跑 dsh）。 */
function existing(): MemberProfilePaths {
  const box = dshSandbox()
  boxes.push(box)
  const paths = memberPathsOf(box.home, 'orkest')
  mkdirSync(paths.dir, { recursive: true })
  writeFileSync(join(paths.dir, 'package.json'), '{}')
  return paths
}

function readAllFromFd(fd: number): string {
  const chunks: Buffer[] = []
  const buf = Buffer.alloc(4096)
  let n: number
  while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) chunks.push(Buffer.from(buf.subarray(0, n)))
  return Buffer.concat(chunks).toString('utf8')
}

test('内容相同不重写：mtime 与 inode 都不变（每次探测 / 拉起都会调到）', async () => {
  const paths = existing()
  await ensureMemberProfile(paths, ENTRY, NO_RUN)
  const old = new Date(1_000_000)
  utimesSync(paths.rootsPatch, old, old)
  const before = statSync(paths.rootsPatch)
  await ensureMemberProfile(paths, ENTRY, NO_RUN)
  const now = statSync(paths.rootsPatch)
  assert.equal(now.mtimeMs, before.mtimeMs, '内容相同不重写')
  assert.equal(now.ino, before.ino)
  assert.equal(now.mode & 0o777, 0o600)
  assert.equal(readFileSync(paths.rootsPatch, 'utf8'), dataRootsPatchOf(paths))
})

test('内容不同则原子替换：先打开旧文件的读者读到完整旧内容（不被截断）、新内容整份落在新 inode 上；权限 0600、不留临时文件', async () => {
  const paths = existing()
  const stale = '# 旧版本生成的数据根补丁\n- id: storage-json\n  config:\n    root: "/stale"\n'
  writeFileSync(paths.rootsPatch, stale, { mode: 0o644 })
  const before = statSync(paths.rootsPatch)
  const fd = openSync(paths.rootsPatch, 'r')
  try {
    await ensureMemberProfile(paths, ENTRY, NO_RUN)
    assert.equal(readAllFromFd(fd), stale, '正在读的 dsh 读到的是完整的旧文件，不是空文件或半截')
  } finally {
    closeSync(fd)
  }
  const now = statSync(paths.rootsPatch)
  assert.notEqual(now.ino, before.ino, '改名替换（原子），不是原地截断重写')
  assert.equal(now.mode & 0o777, 0o600)
  assert.equal(readFileSync(paths.rootsPatch, 'utf8'), dataRootsPatchOf(paths))
  assert.deepEqual(readdirSync(paths.dir).filter(f => f.endsWith('.tmp')), [])
})

test('并发拉起（启动时多个成员同时接管）：同一毫秒里多次写不撞临时名，读者任何时刻都读到完整内容', async () => {
  const paths = existing()
  writeFileSync(paths.rootsPatch, '# stale\n', { mode: 0o600 })
  const want = dataRootsPatchOf(paths)
  const seen = new Set<string>()
  let reading = true
  const reader = (async () => {
    while (reading) {
      try { seen.add(readFileSync(paths.rootsPatch, 'utf8')) } catch (error) { seen.add(`ERR ${(error as NodeJS.ErrnoException).code ?? ''}`) }
      await new Promise(resolve => setImmediate(resolve))
    }
  })()
  await Promise.all(Array.from({ length: 24 }, () => ensureMemberProfile(paths, ENTRY, NO_RUN)))
  reading = false
  await reader
  for (const content of seen) assert.ok(content === want || content === '# stale\n', `读到不完整的文件：${JSON.stringify(content.slice(0, 40))}`)
  assert.equal(readFileSync(paths.rootsPatch, 'utf8'), want)
  assert.deepEqual(readdirSync(paths.dir).filter(f => f.endsWith('.tmp')), [])
})
