/**
 * F042 T006（`FR-001` / `FR-002` / `NFR-001`、`AC-001` / `AC-002`）—— 粘贴路径的规整与按原因分类的校验。
 *
 * 规整七步、WSL 判定三来源、危险根（按 realpath）、`path_not_readable` 从 `path_not_found` 拆出。环境（WSL 与否、
 * 发行版名、主目录）一律注入，测试不依赖本机是不是 WSL。规整对 UNC 路径不做任何文件系统访问（NFR-001）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectWsl, normalizeInputPath, resolveRepoPath } from '../src/project-paths.ts'
import type { PathEnv, ResolvedRepoPath } from '../src/project-paths.ts'
import type { Rejection } from '../src/dispatch-types.ts'

const HOME = '/home/u'
const WSL: PathEnv = { wsl: { distro: 'Ubuntu-26.04' }, home: HOME }
const WSL_UNKNOWN: PathEnv = { wsl: {}, home: HOME }
const LINUX: PathEnv = { wsl: null, home: HOME }

const okPath = (raw: unknown, env: PathEnv): string => {
  const r = normalizeInputPath(raw, env)
  if (!r.ok) throw new Error(`被拒：${r.code} ${r.message}`)
  return r.path
}
const failed = (raw: unknown, env: PathEnv): { code: string; message: string; hint?: string } => {
  const r = normalizeInputPath(raw, env)
  if (r.ok) throw new Error(`应当被拒，却得到 ${r.path}`)
  return r
}

// ── 规整七步 ────────────────────────────────────────────────────────────────

test('第 1 步：去掉首尾空白与一对成对的引号', () => {
  assert.equal(okPath('  /home/u/repo \n', LINUX), '/home/u/repo')
  assert.equal(okPath('"/home/u/my repo"', LINUX), '/home/u/my repo')
  assert.equal(okPath(" '/home/u/repo' ", LINUX), '/home/u/repo')
  // 不成对的引号不去
  assert.equal(failed('"/home/u/repo', LINUX).code, 'invalid_input')
})

test('F042-CODE-006：file://localhost/…（主机名不区分大小写）是本机文件地址，按 file:///… 处理', () => {
  assert.equal(okPath('file://localhost/home/u/my%20repo', LINUX), '/home/u/my repo')
  assert.equal(okPath('file://LocalHost/home/u/repo', LINUX), '/home/u/repo')
  assert.equal(okPath('FILE://LOCALHOST/home/u/repo', WSL), '/home/u/repo')
  assert.equal(failed('file://localhost/C:/Users/u/repo', WSL).hint, '/mnt/c/Users/u/repo', '盘符同 file:///C:/')
  assert.equal(failed('file://localhost', LINUX).code, 'invalid_input', '只有主机没有路径')
  assert.equal(failed('file://localhostx/home/u', LINUX).code, 'unc_unsupported', '只认整段主机名 localhost')
})

test('第 2 步：file:// 前缀——file:///abs 取 /abs 并百分号解码；file:///C:/… 与 file:///C:\\… 按盘符；WSL 主机按 UNC；其余主机拒', () => {
  assert.equal(okPath('file:///home/u/my%20repo', LINUX), '/home/u/my repo')
  assert.equal(okPath('FILE:///home/u/%E4%BB%93%E5%BA%93', LINUX), '/home/u/仓库')
  const drive = failed('file:///C:/Users/u/repo', WSL)
  assert.equal(drive.code, 'windows_drive_path')
  assert.equal(drive.hint, '/mnt/c/Users/u/repo')
  assert.equal(failed('file:///D:\\work\\x', WSL).hint, '/mnt/d/work/x')
  assert.equal(okPath('file://wsl.localhost/Ubuntu-26.04/home/u/repo', WSL), '/home/u/repo')
  assert.equal(okPath('file://wsl$/Ubuntu-26.04/home/u/my%20repo', WSL), '/home/u/my repo')
  assert.equal(failed('file://fileserver/share/repo', WSL).code, 'unc_unsupported')
  assert.equal(failed('file:///home/u/%E4%ZZ', LINUX).code, 'invalid_input', '坏的百分号编码')
  assert.equal(failed('file:///home/u/%00x', LINUX).code, 'invalid_input', '解码出 NUL')
})

test('第 3 步：正斜杠 UNC 视同反斜杠', () => {
  assert.equal(okPath('//wsl.localhost/Ubuntu-26.04/home/u/repo', WSL), '/home/u/repo')
  assert.equal(okPath('//wsl$/Ubuntu-26.04/home/u/repo/', WSL), '/home/u/repo')
  assert.equal(failed('//wsl.localhost/Debian/home/u', WSL).code, 'wsl_other_distro')
})

test('第 4 步：当前发行版（不区分大小写）换算为 Linux 路径', () => {
  assert.equal(okPath('\\\\wsl.localhost\\ubuntu-26.04\\home\\u\\repo\\', WSL), '/home/u/repo')
  assert.equal(okPath('\\\\WSL$\\Ubuntu-26.04\\home\\u', WSL), '/home/u')
  assert.equal(okPath('\\\\wsl.localhost\\Ubuntu-26.04', WSL), '/', '发行版根 = /（随后按危险根拒）')
})

test('第 4 步：他发行版写明两个发行版名', () => {
  const r = failed('\\\\wsl.localhost\\Debian\\home\\u\\repo', WSL)
  assert.equal(r.code, 'wsl_other_distro')
  assert.match(r.message, /Debian/u)
  assert.match(r.message, /Ubuntu-26\.04/u)
})

test('第 4 步：在 WSL 但取不到发行版名 → wsl_distro_unknown，文案请用户粘贴 Linux 路径、不说「不是 WSL」', () => {
  const r = failed('\\\\wsl.localhost\\X\\home\\u\\repo', WSL_UNKNOWN)
  assert.equal(r.code, 'wsl_distro_unknown')
  assert.match(r.message, /Linux 路径/u)
  assert.doesNotMatch(r.message, /不是 WSL|不在 WSL/u)
})

test('第 4 步：不在 WSL 时 WSL 的 UNC 拒；任何环境下其它 UNC 都拒', () => {
  assert.equal(failed('\\\\wsl.localhost\\Ubuntu-26.04\\home\\u', LINUX).code, 'unc_unsupported')
  assert.equal(failed('\\\\fileserver\\share\\repo', WSL).code, 'unc_unsupported')
  assert.equal(failed('\\\\fileserver\\share\\repo', LINUX).code, 'unc_unsupported')
})

test('第 5 步：盘符路径拒，附换算建议「通常是 /mnt/c/…」', () => {
  const r = failed('C:\\Users\\u\\repo', WSL)
  assert.equal(r.code, 'windows_drive_path')
  assert.equal(r.hint, '/mnt/c/Users/u/repo')
  assert.match(r.message, /\/mnt\/c\/Users\/u\/repo/u)
  assert.equal(failed('d:/work/x/', LINUX).hint, '/mnt/d/work/x')
  assert.equal(failed('E:', LINUX).hint, '/mnt/e')
})

test('第 6 步：~ 与 ~/… 展开为服务端主目录；~user 不展开', () => {
  assert.equal(okPath('~', LINUX), HOME)
  assert.equal(okPath('~/projects/a', LINUX), '/home/u/projects/a')
  assert.equal(failed('~bob/x', LINUX).code, 'invalid_input')
})

test('第 7 步：去掉末尾分隔符（/ 本身除外）', () => {
  assert.equal(okPath('/home/u/repo///', LINUX), '/home/u/repo')
  assert.equal(okPath('/', LINUX), '/')
})

test('规整后仍不是绝对路径、空、非字符串 → invalid_input', () => {
  assert.equal(failed('relative/dir', LINUX).code, 'invalid_input')
  assert.equal(failed('   ', LINUX).code, 'invalid_input')
  assert.equal(failed('', LINUX).code, 'invalid_input')
  assert.equal(failed(undefined, LINUX).code, 'invalid_input')
  assert.equal(failed('/home/u/a\0b', LINUX).code, 'invalid_input')
})

// ── WSL 判定三来源 ──────────────────────────────────────────────────────────

const probe = (o: { env?: Record<string, string | undefined>; files?: Record<string, string> }) => ({
  env: o.env ?? {},
  exists: (p: string) => o.files?.[p] !== undefined,
  read: (p: string) => o.files?.[p],
})

test('WSL 判定：WSL_DISTRO_NAME 存在即 WSL 并取它为发行版名', () => {
  assert.deepEqual(detectWsl(probe({ env: { WSL_DISTRO_NAME: 'Ubuntu-26.04' } })), { distro: 'Ubuntu-26.04' })
})

test('WSL 判定：没有变量但 WSLInterop 存在 → WSL、发行版未知', () => {
  assert.deepEqual(detectWsl(probe({ files: { '/proc/sys/fs/binfmt_misc/WSLInterop': 'enabled\n' } })), {})
})

test('WSL 判定：没有变量但 osrelease 含 microsoft（不区分大小写） → WSL、发行版未知', () => {
  assert.deepEqual(detectWsl(probe({ files: { '/proc/sys/kernel/osrelease': '6.18.33.2-Microsoft-standard-WSL2\n' } })), {})
})

test('WSL 判定：三者都没有 → 不是 WSL', () => {
  assert.equal(detectWsl(probe({ files: { '/proc/sys/kernel/osrelease': '6.8.0-45-generic\n' } })), null)
  assert.equal(detectWsl(probe({})), null)
})

// ── 校验：危险根、拆分后的原因码 ──────────────────────────────────────────

const isRejection = (v: unknown): v is Rejection => typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false
const code = (v: ResolvedRepoPath | Rejection): string | undefined => (isRejection(v) ? v.code : undefined)

async function withDirs(run: (c: { root: string; home: string; env: PathEnv }) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'f042-paths-')))
  const home = join(root, 'home-of-server')
  mkdirSync(home)
  try { await run({ root, home, env: { wsl: { distro: 'Ubuntu-26.04' }, home } }) } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('危险根逐项（封闭名单）：/、/home、/root、/var、/etc、/tmp、/usr、/opt、/mnt、/mnt/<字母>、服务端主目录本身', () => withDirs(async ({ home, env }) => {
  for (const p of ['/', '/home', '/root', '/var', '/etc', '/tmp', '/usr', '/opt', '/mnt', '/mnt/c', '/mnt/Z']) {
    assert.equal(code(await resolveRepoPath(p, env)), 'dangerous_root', p)
  }
  assert.equal(code(await resolveRepoPath(home, env)), 'dangerous_root', '主目录本身')
  assert.equal(code(await resolveRepoPath('~', env)), 'dangerous_root', '~ 即主目录')
  assert.equal(code(await resolveRepoPath('\\\\wsl.localhost\\Ubuntu-26.04', env)), 'dangerous_root', '发行版根')
}))

test('危险根按 realpath：指向危险根的符号链接、/tmp/.. 一类写法都拒；主目录的子目录可用', () => withDirs(async ({ root, home, env }) => {
  symlinkSync('/tmp', join(root, 'to-tmp'))
  symlinkSync(home, join(root, 'to-home'))
  assert.equal(code(await resolveRepoPath(join(root, 'to-tmp'), env)), 'dangerous_root')
  assert.equal(code(await resolveRepoPath(join(root, 'to-home'), env)), 'dangerous_root')
  assert.equal(code(await resolveRepoPath('/tmp/../usr', env)), 'dangerous_root')
  mkdirSync(join(home, 'projects', 'a'), { recursive: true })
  const r = await resolveRepoPath('~/projects/a/', env)
  assert.ok(!isRejection(r), JSON.stringify(r))
  assert.equal(r.real, join(home, 'projects', 'a'))
  assert.equal(r.name, 'a')
}))

test('path_not_found 收窄为不存在（ENOENT / ENOTDIR）；不是目录照旧 path_not_directory', () => withDirs(async ({ root, env }) => {
  writeFileSync(join(root, 'file.txt'), 'x')
  assert.equal(code(await resolveRepoPath(join(root, 'nope'), env)), 'path_not_found')
  assert.equal(code(await resolveRepoPath(join(root, 'file.txt', 'x'), env)), 'path_not_found', 'ENOTDIR')
  assert.equal(code(await resolveRepoPath(join(root, 'file.txt'), env)), 'path_not_directory')
}))

test('path_not_readable 从 path_not_found 拆出：上级不可进入、目录本身不可读', { skip: process.getuid?.() === 0 ? 'root 不受权限限制' : false }, () => withDirs(async ({ root, env }) => {
  const parent = join(root, 'locked')
  mkdirSync(join(parent, 'repo'), { recursive: true })
  const self = join(root, 'unreadable')
  mkdirSync(self)
  chmodSync(parent, 0o000)
  chmodSync(self, 0o000)
  try {
    const under = await resolveRepoPath(join(parent, 'repo'), env)
    assert.equal(code(under), 'path_not_readable')
    assert.equal(code(await resolveRepoPath(self, env)), 'path_not_readable')
  } finally {
    chmodSync(parent, 0o755)
    chmodSync(self, 0o755)
  }
}))

test('当前发行版的 UNC 换算后按 Linux 路径校验并存真实路径；不存在时文案写 Linux 路径', () => withDirs(async ({ root, env }) => {
  const repo = join(root, 'repo')
  mkdirSync(repo)
  const unc = `\\\\wsl.localhost\\ubuntu-26.04${repo.replaceAll('/', '\\')}\\`
  const r = await resolveRepoPath(unc, env)
  assert.ok(!isRejection(r), JSON.stringify(r))
  assert.equal(r.real, repo)
  assert.equal(r.name, 'repo')
  const gone = await resolveRepoPath(`${unc}nope`, env)
  assert.equal(code(gone), 'path_not_found')
  assert.match((gone as Rejection).message, new RegExp(`${root}/repo/nope`, 'u'))
}))

test('NFR-001：规整与校验对 UNC 路径不做任何文件系统访问（只访问换算后的 Linux 路径）', () => withDirs(async ({ root, env }) => {
  const require = createRequire(import.meta.url)
  const fsp = require('node:fs/promises') as Record<string, unknown>
  const fs = require('node:fs') as Record<string, unknown>
  const touched: string[] = []
  const names = ['realpath', 'stat', 'lstat', 'access', 'readdir', 'open'] as const
  const saved = new Map<string, unknown>()
  for (const [mod, tag] of [[fsp, 'p'], [fs, 's']] as const) {
    for (const n of [...names, ...names.map(x => `${x}Sync`)]) {
      const orig = mod[n]
      if (typeof orig !== 'function') continue
      saved.set(`${tag}:${n}`, orig)
      mod[n] = (...args: unknown[]) => { touched.push(String(args[0])); return (orig as (...a: unknown[]) => unknown)(...args) }
    }
  }
  syncBuiltinESMExports()
  try {
    mkdirSync(join(root, 'repo'))
    for (const raw of [
      '\\\\wsl.localhost\\Debian\\home\\u',
      '\\\\fileserver\\share\\repo',
      '//wsl$/Other/x',
      'file://fileserver/share',
      `\\\\wsl.localhost\\Ubuntu-26.04${join(root, 'repo').replaceAll('/', '\\')}`,
    ]) {
      await resolveRepoPath(raw, env)
      normalizeInputPath(raw, env)
    }
  } finally {
    for (const [mod, tag] of [[fsp, 'p'], [fs, 's']] as const) {
      for (const [k, v] of saved) if (k.startsWith(`${tag}:`)) mod[k.slice(2)] = v
    }
    syncBuiltinESMExports()
  }
  const unc = touched.filter(p => p.startsWith('\\\\') || p.startsWith('//') || /wsl\.localhost|wsl\$|fileserver/iu.test(p))
  assert.deepEqual(unc, [], `访问了 UNC 路径：${unc.join(', ')}`)
  assert.ok(touched.some(p => p.startsWith(join(root, 'repo'))), '换算后的 Linux 路径照常校验（夹具确实在记录访问）')
}))
