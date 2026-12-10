/**
 * F052 T033（`FR-009`, `AC-007`；design §3「私有 profile 的创建」、spec §3 边界场景，#50）—— 私有成员 profile 的创建不整目录替换。
 *
 * dsh 0.2.2 的 `--from-default-profile` 对已存在的目标是**整目录替换**（`apps/cli/src/profile-boot.ts` 的
 * `initializeProfileFromDefault`：旧目录先改名进 staging、新模板改名到位、再删 staging）。两个 Orkest 进程同时探测时，后到者会把
 * 先到者建好、已开始写私有会话（`data/sessions`）的 profile 整个换掉。所以：在同级临时 home 里建好再 `rename` 到位，改名失败而目标已有
 * `package.json` 即复用对方；目录存在有 `package.json` 复用；存在但缺 `package.json` 报错、不拉起。进程只经 `run`（`ctx.subprocess`，#1）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { STAGING_INFIX, STAGING_STALE_MS, ensureMemberProfile, memberPathsOf, missingPackageJsonReason, sweepStaleStaging } from '../src/member-profile.ts'
import type { MemberProfilePaths, RunLike } from '../src/member-profile.ts'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const ENTRY = { node: '/usr/bin/node', bin: '/opt/dsh/apps/cli/lib/bin.js' }

function fresh(): MemberProfilePaths {
  const root = mkdtempSync(join(tmpdir(), 'orkest-member-profile-'))
  roots.push(root)
  const home = join(root, 'home')
  mkdirSync(home)
  return memberPathsOf(home, 'orkest')
}

interface Call { readonly argv: readonly string[]; readonly env: Readonly<Record<string, string>> | undefined; readonly cwd: string }

/** 像 dsh 一样在 `<DSH_HOME>/profiles/<名>` 建 profile 的 run 替身；`before` 在建好之前调用（可等待，用来排出并发顺序）。 */
function dshLike(calls: Call[], before: () => Promise<void> | void = () => undefined): RunLike {
  return async spec => {
    calls.push({ argv: spec.argv, env: spec.env, cwd: spec.cwd })
    await before()
    const name = spec.argv[spec.argv.indexOf('--profile') + 1] as string
    const dir = join(spec.env?.['DSH_HOME'] ?? '/nonexistent', 'profiles', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `dsh-profile-${name}`, private: true }))
    writeFileSync(join(dir, 'cordis.yml'), '[]\n')
    return { code: 0, lines: ['[]'], stderr: '', timedOut: false, truncated: false }
  }
}

const stagingLeft = (paths: MemberProfilePaths) => readdirSync(join(paths.home, 'profiles')).filter(n => n.includes(STAGING_INFIX))

test('目录不存在：在同级临时 home 里建好（DSH_HOME 指向临时 home，不碰真实 DSH_HOME），再改名到位；临时 home 删掉', async () => {
  const paths = fresh()
  const calls: Call[] = []
  assert.equal(await ensureMemberProfile(paths, ENTRY, dshLike(calls)), true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.argv, [ENTRY.node, ENTRY.bin, '--profile', 'orkest-member-orkest', '--from-default-profile', 'acp', '--dump-config'])
  const staging = calls[0]?.env?.['DSH_HOME'] ?? ''
  assert.notEqual(staging, paths.home, '--from-default-profile 不在真实 DSH_HOME 上跑（0.2.2 对已存在目标整目录替换）')
  assert.equal(staging.startsWith(join(paths.home, 'profiles', `.orkest-member-orkest${STAGING_INFIX}`)), true, '临时 home 与目标同级（同一文件系统，rename 原子）')
  assert.deepEqual(JSON.parse(readFileSync(join(paths.dir, 'package.json'), 'utf8')), { name: 'dsh-profile-orkest-member-orkest', private: true }, 'package.json 的名字与最终目录一致')
  assert.deepEqual(stagingLeft(paths), [])
  assert.equal(existsSync(paths.rootsPatch), true)
})

test('并发两次创建只有一个胜出：两方都在临时 home 里建好，先改名者胜，后到者改名失败即复用对方，不整目录替换；都不留临时 home', async () => {
  const paths = fresh()
  const calls: Call[] = []
  let arrived = 0
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const run = dshLike(calls, async () => { arrived += 1; if (arrived === 2) release(); await barrier })
  const [a, b] = await Promise.all([ensureMemberProfile(paths, ENTRY, run), ensureMemberProfile(paths, ENTRY, run)])
  assert.equal(calls.length, 2, '两方都进了创建（都没看到目录）')
  assert.deepEqual([a, b].sort(), [false, true], '只有一方报「本次新建」')
  assert.equal(existsSync(join(paths.dir, 'package.json')), true)
  assert.deepEqual(stagingLeft(paths), [])
})

test('并发方先改名到位、且已开始写私有会话：后到者复用对方的 profile，会话文件原样保留（不替换）', async () => {
  const paths = fresh()
  const calls: Call[] = []
  const sentinel = join(paths.sessionsRoot, 'bucket', 'ses_1', 'session.v4.jsonl')
  const run = dshLike(calls, () => {
    // 另一个进程在本方建临时 profile 期间建好了正式 profile 并写了会话。
    mkdirSync(join(sentinel, '..'), { recursive: true })
    writeFileSync(join(paths.dir, 'package.json'), JSON.stringify({ name: 'dsh-profile-orkest-member-orkest', winner: true }))
    writeFileSync(sentinel, 'member session\n')
  })
  assert.equal(await ensureMemberProfile(paths, ENTRY, run), false)
  assert.equal(readFileSync(sentinel, 'utf8'), 'member session\n', '私有会话没被删')
  assert.equal((JSON.parse(readFileSync(join(paths.dir, 'package.json'), 'utf8')) as { winner?: boolean }).winner, true, '对方的 profile 没被替换')
  assert.deepEqual(stagingLeft(paths), [])
})

test('目录存在且有 package.json：复用，不跑 --from-default-profile；已有的私有会话原样', async () => {
  const paths = fresh()
  mkdirSync(join(paths.sessionsRoot, 'b'), { recursive: true })
  writeFileSync(join(paths.dir, 'package.json'), '{"name":"dsh-profile-orkest-member-orkest"}')
  writeFileSync(join(paths.sessionsRoot, 'b', 'keep.txt'), 'keep')
  const calls: Call[] = []
  assert.equal(await ensureMemberProfile(paths, ENTRY, dshLike(calls)), false)
  assert.equal(calls.length, 0)
  assert.equal(readFileSync(join(paths.sessionsRoot, 'b', 'keep.txt'), 'utf8'), 'keep')
})

test('目录存在但缺 package.json：报错、不拉起（不跑 --from-default-profile），目录内容原样', async () => {
  const paths = fresh()
  mkdirSync(join(paths.sessionsRoot, 'b'), { recursive: true })
  writeFileSync(join(paths.sessionsRoot, 'b', 'keep.txt'), 'keep')
  const calls: Call[] = []
  await assert.rejects(ensureMemberProfile(paths, ENTRY, dshLike(calls)), (e: unknown) => (e as Error).message === missingPackageJsonReason(paths))
  assert.match(missingPackageJsonReason(paths), /存在但缺 package\.json.*整目录替换/u)
  assert.equal(calls.length, 0)
  assert.equal(readFileSync(join(paths.sessionsRoot, 'b', 'keep.txt'), 'utf8'), 'keep')
  assert.equal(existsSync(join(paths.dir, 'package.json')), false)
})

test('创建失败（退出码非 0 / 没建出 package.json）：报错带 stderr 尾部，目标不出现，临时 home 删掉', async () => {
  const paths = fresh()
  const failing: RunLike = async () => ({ code: 3, lines: [], stderr: 'dsh: boom\n', timedOut: false, truncated: false })
  await assert.rejects(ensureMemberProfile(paths, ENTRY, failing), /创建私有 profile orkest-member-orkest 失败（退出码 3：dsh: boom）/u)
  assert.equal(existsSync(paths.dir), false)
  assert.deepEqual(stagingLeft(paths), [])
  const empty: RunLike = async () => ({ code: 0, lines: [], stderr: '', timedOut: false, truncated: false })
  await assert.rejects(ensureMemberProfile(paths, ENTRY, empty), /创建私有 profile orkest-member-orkest 失败（退出码 0）/u)
  assert.deepEqual(stagingLeft(paths), [])
})

test('F052-CODE-005：被强杀留下的临时 home 超过 1 小时即在下次创建 / 复用时清扫；新近的（并发方正在用）、别的目录、符号链接不动', async () => {
  const paths = fresh()
  const profiles = join(paths.home, 'profiles')
  mkdirSync(profiles, { recursive: true })
  const old = Date.now() / 1000 - STAGING_STALE_MS / 1000 - 60
  const plant = (name: string, stale: boolean): string => {
    const dir = join(profiles, name)
    mkdirSync(join(dir, 'profiles', 'x'), { recursive: true })
    writeFileSync(join(dir, 'profiles', 'x', 'package.json'), '{}')
    if (stale) utimesSync(dir, old, old)
    return dir
  }
  plant(`.${paths.name}${STAGING_INFIX}aaaaaa`, true)
  plant(`.orkest-member-other${STAGING_INFIX}bbbbbb`, true)
  plant(`.${paths.name}${STAGING_INFIX}cccccc`, false)
  plant('my-profile', true)
  plant(`.unrelated${STAGING_INFIX}dddddd`, true)
  const outside = mkdtempSync(join(tmpdir(), 'orkest-member-profile-outside-'))
  roots.push(outside)
  writeFileSync(join(outside, 'keep'), 'x')
  symlinkSync(outside, join(profiles, `.orkest-member-link${STAGING_INFIX}eeeeee`))

  const created = await ensureMemberProfile(paths, ENTRY, dshLike([]))
  assert.equal(created, true)
  assert.deepEqual(readdirSync(profiles).sort(), [
    `.${paths.name}${STAGING_INFIX}cccccc`, `.orkest-member-link${STAGING_INFIX}eeeeee`, `.unrelated${STAGING_INFIX}dddddd`, paths.name, 'my-profile',
  ].sort(), '只删超时的成员临时 home；新近的、非成员前缀、普通 profile、符号链接都留着')
  assert.equal(readFileSync(join(outside, 'keep'), 'utf8'), 'x', '不跟随符号链接')

  // profile 已在（复用路径）也清扫：再放一个超时残留，下次 ensure 时删掉。
  plant(`.${paths.name}${STAGING_INFIX}ffffff`, true)
  assert.equal(await ensureMemberProfile(paths, ENTRY, dshLike([])), false)
  assert.equal(existsSync(join(profiles, `.${paths.name}${STAGING_INFIX}ffffff`)), false)
  // profiles 目录不存在：不抛。
  assert.deepEqual(await sweepStaleStaging(join(paths.home, 'no-such')), [])
})
