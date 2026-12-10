/**
 * F014 T014 Windows（spec NFR-005 / AC-012；探针 T003）：只信脚本按标记求和的结果；任何失败都是「读不出」，绝不猜；后台刷新不阻塞、同时最多一次、全部成员共用；脚本经 `-EncodedCommand`，只输出标记与字节数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseWindowsReaderOutput, windowsReaderArgv, WindowsMemoryReader } from '../src/process-memory-windows.ts'
import { MemberMarks } from '../src/member-mark.ts'
import { MemberMemory } from '../src/process-memory.ts'

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

test('argv：-EncodedCommand 是 UTF-16LE base64，脚本带宿主 pid、只取工作集，输出里没有命令行', () => {
  const argv = windowsReaderArgv(4321)
  assert.deepEqual(argv.slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand'])
  const script = Buffer.from(argv[4] ?? '', 'base64').toString('utf16le')
  assert.match(script, /\$hostPid = 4321/u)
  assert.match(script, /ORKEST_MEMBER_MARK=/u)
  assert.match(script, /Property ProcessId,ParentProcessId,CreationDate,WorkingSetSize/u)
  assert.doesNotMatch(script, /CommandLine|ExecutablePath/u, '不读命令行，不靠它推断')
  assert.doesNotMatch(script, /@@HOST@@/u)
})

test('解析：对象 → 映射；非 JSON、数组、负数、非数字一律读不出', () => {
  assert.deepEqual([...(parseWindowsReaderOutput('{"a":10,"b":20}\r\n') ?? [])], [['a', 10], ['b', 20]])
  for (const bad of ['', 'oops', '[1]', 'null', '{"a":-1}', '{"a":"1"}']) assert.equal(parseWindowsReaderOutput(bad), undefined, bad)
})

test('第一次读不阻塞、返回 undefined；同时只跑一次；读完通知；30 秒内共用结果；过期才重跑', async () => {
  let now = 1000
  let calls = 0
  let notified = 0
  const reader = new WindowsMemoryReader({ exec: async () => { calls += 1; return { exitCode: 0, stdout: '{"m1":100,"m2":200}' } }, now: () => now, cacheMs: 30_000, onRefreshed: () => { notified += 1 } })
  assert.equal(reader.read('m1'), undefined, '首读不等')
  assert.equal(reader.read('m2'), undefined)
  await tick()
  assert.equal(calls, 1, '同时只跑一次')
  assert.equal(notified, 1)
  assert.equal(reader.read('m1'), 100)
  assert.equal(reader.read('m2'), 200)
  assert.equal(reader.read('m3'), undefined, '没有这个标记即读不出，不是 0')
  assert.equal(calls, 1, '缓存内不再跑')
  now += 30_000
  assert.equal(reader.read('m1'), 100, '过期先给旧值，后台刷新')
  await tick()
  assert.equal(calls, 2)
})

test('非零退出 / 抛错 / 解析失败：读不出，并清掉旧值（不拿旧读数冒充）', async () => {
  let now = 0
  let reply: () => Promise<{ exitCode: number | null; stdout: string }> = async () => ({ exitCode: 0, stdout: '{"m":1}' })
  const reader = new WindowsMemoryReader({ exec: () => reply(), now: () => now, cacheMs: 10 })
  reader.read('m')
  await tick()
  assert.equal(reader.read('m'), 1)
  for (const bad of [async () => ({ exitCode: 1, stdout: '{"m":1}' }), async () => { throw new Error('timeout') }, async () => ({ exitCode: 0, stdout: 'nope' })]) {
    reply = bad
    now += 10
    reader.read('m')
    await tick()
    assert.equal(reader.read('m'), undefined)
    reply = async () => ({ exitCode: 0, stdout: '{"m":1}' })
    now += 10
    reader.read('m')
    await tick()
    assert.equal(reader.read('m'), 1)
  }
})

test('MemberMemory：win32 走读取器（按该成员的标记）；没注入读取器即读不出', async () => {
  const marks = new MemberMarks()
  const env = marks.issue('s1')
  const mark = env.ORKEST_MEMBER_MARK ?? ''
  const reader = new WindowsMemoryReader({ exec: async () => ({ exitCode: 0, stdout: JSON.stringify({ [mark]: 77 }) }), cacheMs: 30_000 })
  const memory = new MemberMemory(marks, { platform: 'win32', windows: reader })
  assert.equal(memory.rssOf('s1'), undefined)
  await tick()
  assert.equal(memory.rssOf('s1'), 77)
  assert.equal(new MemberMemory(marks, { platform: 'win32' }).rssOf('s1'), undefined)
})
