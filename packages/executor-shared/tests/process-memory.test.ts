/**
 * F014 T014（spec FR-015 / NFR-005；design §5「pid 与内存读数」；探针 spikes/member-memory-probe T001）——成员进程内存读数。
 *
 * 锁（Linux）：扫 `/proc/*\/environ`，带该成员标记的**全部**进程（含继承标记的子孙）`VmRSS` 直接求和、不下行取进程树；
 * 读不了的条目跳过；一个都没找到 → 读不出（`undefined`，不是 0）；30 秒缓存。非 Linux 平台一律读不出（Windows 按 T003 结论）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MEMBER_MARK_ENV, MemberMarks } from '../src/member-mark.ts'
import { MemberMemory, readMarkedRssBytes } from '../src/process-memory.ts'

function fakeProc(procs: Record<string, { env: Record<string, string>; rssKb?: number; unreadable?: boolean }>): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'f014-proc-'))
  for (const [pid, p] of Object.entries(procs)) {
    const dir = join(root, pid)
    mkdirSync(dir)
    writeFileSync(join(dir, 'environ'), Object.entries(p.env).map(([k, v]) => `${k}=${v}`).join('\0') + '\0')
    writeFileSync(join(dir, 'status'), `Name:\tx\nPPid:\t1\n${p.rssKb === undefined ? '' : `VmRSS:\t   ${p.rssKb} kB\n`}`)
    if (p.unreadable === true) chmodSync(join(dir, 'environ'), 0o000)
  }
  mkdirSync(join(root, 'self'))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('带标记的全部进程直接求和；清空环境的子孙不计；别的成员不计', () => {
  const p = fakeProc({
    '100': { env: { [MEMBER_MARK_ENV]: 'aa', PATH: '/bin' }, rssKb: 200_000 },
    '101': { env: { [MEMBER_MARK_ENV]: 'aa' }, rssKb: 30_000 }, // 继承标记的子进程（bash / MCP 服务器）
    '102': { env: { PATH: '/bin' }, rssKb: 9_000 }, // env -i 的子孙
    '200': { env: { [MEMBER_MARK_ENV]: 'bb' }, rssKb: 500_000 },
    '300': { env: { [MEMBER_MARK_ENV]: 'aa' } }, // 僵尸 / 内核线程没有 VmRSS
  })
  try {
    assert.equal(readMarkedRssBytes('aa', { procRoot: p.root, platform: 'linux' }), 230_000 * 1024)
    assert.equal(readMarkedRssBytes('bb', { procRoot: p.root, platform: 'linux' }), 500_000 * 1024)
  } finally { p.cleanup() }
})

test('一个都没找到 → 读不出（undefined，不是 0）；非 Linux → 读不出', () => {
  const p = fakeProc({ '100': { env: { [MEMBER_MARK_ENV]: 'aa' }, rssKb: 1 } })
  try {
    assert.equal(readMarkedRssBytes('zz', { procRoot: p.root, platform: 'linux' }), undefined)
    assert.equal(readMarkedRssBytes('aa', { procRoot: p.root, platform: 'win32' }), undefined)
    assert.equal(readMarkedRssBytes('aa', { procRoot: join(p.root, 'missing'), platform: 'linux' }), undefined)
  } finally { p.cleanup() }
})

test('读不了的 environ 跳过，不影响其余', { skip: process.getuid?.() === 0 ? 'root 读得了 0000 权限的文件' : false }, () => {
  const p = fakeProc({
    '100': { env: { [MEMBER_MARK_ENV]: 'aa' }, rssKb: 10 },
    '101': { env: { [MEMBER_MARK_ENV]: 'aa' }, rssKb: 99, unreadable: true },
  })
  try {
    assert.equal(readMarkedRssBytes('aa', { procRoot: p.root, platform: 'linux' }), 10 * 1024)
  } finally { p.cleanup() }
})

test('MemberMemory：按会话的标记读、30 秒缓存；没有标记的会话读不出', () => {
  const p = fakeProc({ '100': { env: { [MEMBER_MARK_ENV]: 'placeholder' }, rssKb: 10 } })
  try {
    const marks = new MemberMarks()
    const env = marks.issue('s1')
    const mark = env[MEMBER_MARK_ENV]!
    writeFileSync(join(p.root, '100', 'environ'), `${MEMBER_MARK_ENV}=${mark}\0`)
    let now = 0
    const memory = new MemberMemory(marks, { procRoot: p.root, platform: 'linux', now: () => now })
    assert.equal(memory.rssOf('s1'), 10 * 1024)
    writeFileSync(join(p.root, '100', 'status'), 'VmRSS:\t20 kB\n')
    now += 29_000
    assert.equal(memory.rssOf('s1'), 10 * 1024, '30 秒内复用')
    now += 2_000
    assert.equal(memory.rssOf('s1'), 20 * 1024)
    assert.equal(memory.rssOf('nope'), undefined)
  } finally { p.cleanup() }
})

test('MemberMarks：每次拉起换一个 128 位随机标记', () => {
  const marks = new MemberMarks()
  const a = marks.issue('s1')[MEMBER_MARK_ENV]
  const b = marks.issue('s1')[MEMBER_MARK_ENV]
  assert.match(a ?? '', /^[0-9a-f]{32}$/)
  assert.notEqual(a, b, '复活拉起新进程即换新标记')
  assert.equal(marks.markOf('s1'), b)
})
