/**
 * 本包测试的公共夹具：真实 `LocalSubprocessRuntime`（同 runner-local 的测试）+ 临时 git 仓库。
 *
 * 夹具搭建（`git init` / commit / gc）直接用 `spawnSync`：它是**测试自己**在造仓库，不是被测代码的
 * spawn 通道；被测代码的 git 一律经 `subprocessGitRunner(ctx.subprocess)`（静默失效 #1）。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

import { subprocessGitRunner } from '../src/index.ts'
import type { GitRunner, SnapshotStore } from '../src/index.ts'

/** 一个最小 Cordis 容器 + 本机 provider，包成 GitRunner。 */
export function makeRunner(opts?: { gitPath?: string }): GitRunner {
  const ctx = new Context()
  return subprocessGitRunner(new LocalSubprocessRuntime(ctx), opts)
}

/** 夹具用 git：固定身份、不读用户全局配置，失败即抛。 */
export function sh(cwd: string, args: readonly string[], env: Record<string, string> = {}): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
      ...env,
    },
  })
  if (r.status !== 0) throw new Error(`fixture git ${args.join(' ')} failed (${r.status}): ${r.stderr}`)
  return r.stdout
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `ws-snap-${prefix}-`))
}

/** 写文件（自动建父目录）。 */
export function put(root: string, rel: string, content: string | Uint8Array): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), content)
}

/** 建一个带一次提交的仓库；`files` 为首次提交的内容。 */
export function makeRepo(files: Record<string, string | Uint8Array>): string {
  const root = tempDir('repo')
  sh(root, ['init', '-q', '-b', 'main'])
  for (const [rel, content] of Object.entries(files)) put(root, rel, content)
  sh(root, ['add', '-A'])
  sh(root, ['commit', '-q', '-m', 'init'])
  return root
}

/** 仓库外的私有对象目录（调用方决定路径，库负责建）。 */
export function makeStore(): SnapshotStore {
  return { objectsDir: join(tempDir('store'), 'objects') }
}

/** 目录下全部文件的「相对路径 → 内容 sha256」（符号链接记目标）；不看 mtime（DQ-002 §4 第 1 条）。 */
export function fingerprint(dir: string, out = new Map<string, string>(), rel = ''): Map<string, string> {
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel === '' ? d.name : `${rel}/${d.name}`
    const abs = join(dir, r)
    if (d.isSymbolicLink()) out.set(r, `link:${readlinkSync(abs)}`)
    else if (d.isDirectory()) { out.set(`${r}/`, 'dir'); fingerprint(dir, out, r) }
    else out.set(r, createHash('sha256').update(readFileSync(abs)).digest('hex'))
  }
  return out
}

/** 私有对象目录里的松散对象 id 集合。 */
export function looseObjects(objectsDir: string): Set<string> {
  const ids = new Set<string>()
  let fanout: string[]
  try { fanout = readdirSync(objectsDir) } catch { return ids }
  for (const dir of fanout) {
    if (!/^[0-9a-f]{2}$/.test(dir)) continue
    for (const f of readdirSync(join(objectsDir, dir))) if (/^[0-9a-f]+$/.test(f)) ids.add(dir + f)
  }
  return ids
}

/** 不写对象地算一个文件的 blob id。 */
export function blobIdOf(root: string, rel: string): string {
  return sh(root, ['hash-object', '--no-filters', '--', rel]).trim()
}

/** `n` 行文本：`line 1` … `line n`。 */
export function numbered(n: number, edit: Record<number, string> = {}): string {
  return Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
}
