/**
 * F008 FR-001 / AC-001 —— 载体解析：进程内 `PATH` 扫描 + realpath 选 zcode-app-cli 的 shim，不 exec；
 * 用户分发脚本 / 桌面启动器跳过并进诊断；配置覆盖同样过 realpath 校验；runner 解析出的非 shim 路径判不可用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CliDetection, CliSpec, LocalRunner, ManagedProcess, RunResult, RunSpec, SpawnSpec } from '@qiaozhi/orkest-runner-local'

import { isShimRealpath, resolveCarrier } from '../src/carrier.ts'
import type { CarrierFs } from '../src/carrier.ts'
import { ZcodeProbe } from '../src/probe.ts'

const SHIM_LINK = '/home/u/.nvm/versions/node/v24.20.0/bin/zcode'
const SHIM_REAL = '/home/u/.nvm/versions/node/v24.20.0/lib/node_modules/zcode-app-cli/bin/zcode.js'
const DISPATCH = '/home/u/.local/bin/zcode'
const DESKTOP = '/opt/ZCode/zcode'

/** 本机实测布局：`PATH` 第 3 项是用户分发脚本，第 6 项才是 nvm 下的 shim。 */
function fakeFs(files: Record<string, string>): CarrierFs & { realpathCalls: string[] } {
  const calls: string[] = []
  return {
    realpathCalls: calls,
    isExecutable: path => path in files,
    realpath: path => {
      calls.push(path)
      const real = files[path]
      if (real === undefined) throw new Error(`ENOENT ${path}`)
      return real
    },
  }
}

const PATH_ENV = ['/usr/local/sbin', '/usr/bin', '/home/u/.local/bin', '/opt/ZCode', '/snap/bin', '/home/u/.nvm/versions/node/v24.20.0/bin'].join(':')

test('PATH 上分发脚本与桌面启动器在前：选中 shim，前两者跳过并记入诊断', () => {
  const fs = fakeFs({ [DISPATCH]: DISPATCH, [DESKTOP]: DESKTOP, [SHIM_LINK]: SHIM_REAL })
  const r = resolveCarrier({ pathEnv: PATH_ENV }, fs)
  assert.equal(r.ok, true)
  assert.ok(r.ok)
  assert.equal(r.shim, SHIM_LINK)
  assert.equal(r.realpath, SHIM_REAL)
  assert.deepEqual(r.skipped.map(s => s.path), [DISPATCH, DESKTOP])
  assert.match(r.skipped[0]?.reason ?? '', /不是 zcode-app-cli 的 shim/u)
})

test('PATH 上只有分发脚本：不可用，原因写明「PATH 上的 zcode 不是 zcode-app-cli：<路径>」', () => {
  const r = resolveCarrier({ pathEnv: PATH_ENV }, fakeFs({ [DISPATCH]: DISPATCH }))
  assert.equal(r.ok, false)
  assert.ok(!r.ok)
  assert.match(r.reason, /未找到 zcode-app-cli（PATH 上的 zcode 不是 zcode-app-cli：/u)
  assert.ok(r.reason.includes(DISPATCH))
})

test('PATH 上没有任何 zcode：不可用并说明', () => {
  const r = resolveCarrier({ pathEnv: PATH_ENV }, fakeFs({}))
  assert.equal(r.ok, false)
  assert.ok(!r.ok)
  assert.match(r.reason, /没有名为 zcode 的可执行文件/u)
})

test('配置覆盖：仍须过 realpath 校验，指向分发脚本即失败、不再回退查 PATH', () => {
  const fs = fakeFs({ [DISPATCH]: DISPATCH, [SHIM_LINK]: SHIM_REAL })
  const bad = resolveCarrier({ binary: DISPATCH, pathEnv: PATH_ENV }, fs)
  assert.equal(bad.ok, false)
  assert.ok(!bad.ok)
  assert.match(bad.reason, /配置的 zcode 路径不是 zcode-app-cli/u)
  const good = resolveCarrier({ binary: SHIM_LINK, pathEnv: '' }, fs)
  assert.equal(good.ok, true)
})

test('shim 判定只认 realpath 后缀 zcode-app-cli/bin/zcode.js', () => {
  assert.equal(isShimRealpath(SHIM_REAL), true)
  assert.equal(isShimRealpath('/home/u/.local/bin/zcode'), false)
  assert.equal(isShimRealpath('/x/zcode-app-cli/bin/zcode.js.bak'), false)
})

class DetectRunner implements LocalRunner {
  readonly runtimeId = 'local'
  readonly specs: CliSpec[] = []
  readonly answer: (spec: CliSpec) => CliDetection
  constructor(answer: (spec: CliSpec) => CliDetection) { this.answer = answer }
  async detect(spec: CliSpec): Promise<CliDetection> { this.specs.push(spec); return this.answer(spec) }
  async run(spec: RunSpec): Promise<RunResult> { throw new Error(`不应 run ${spec.argv.join(' ')}`) }
  spawn(spec: SpawnSpec): ManagedProcess { throw new Error(`不应 spawn ${spec.argv.join(' ')}`) }
  async disposeAll(): Promise<void> { /* 无 */ }
}

test('版本经 runner 读取：detect 只收到解析出的 shim 绝对路径（不按名字查 PATH）', async () => {
  const runner = new DetectRunner(spec => ({ executorId: 'zcode', state: 'online', path: spec.binNames[0], version: '3.11.2-22', observedAt: 1 }))
  const probe = new ZcodeProbe({ runner, spawn: () => { throw new Error('不应拉起') }, fs: fakeFs({ [DISPATCH]: DISPATCH, [SHIM_LINK]: SHIM_REAL }), pathEnv: PATH_ENV })
  const d = await probe.detect()
  assert.equal(d.state, 'online')
  assert.deepEqual(runner.specs.map(s => s.binNames), [[SHIM_LINK]])
  assert.deepEqual(runner.specs[0]?.versionArgs, ['--version'])
})

test('runner 的覆盖（cliPaths / 环境变量）解析到非 shim：判 missing_binary', async () => {
  const runner = new DetectRunner(() => ({ executorId: 'zcode', state: 'online', path: DISPATCH, version: '3.11.2-22', observedAt: 1 }))
  const probe = new ZcodeProbe({ runner, spawn: () => { throw new Error('不应拉起') }, fs: fakeFs({ [DISPATCH]: DISPATCH, [SHIM_LINK]: SHIM_REAL }), pathEnv: PATH_ENV })
  const d = await probe.detect()
  assert.equal(d.state, 'offline')
  assert.match(d.reason ?? '', /^missing_binary：.*不是 zcode-app-cli 的 shim/u)
})

test('找不到 shim：探测离线 missing_binary，不调用 runner', async () => {
  const runner = new DetectRunner(() => { throw new Error('不应探测版本') })
  const probe = new ZcodeProbe({ runner, spawn: () => { throw new Error('不应拉起') }, fs: fakeFs({ [DISPATCH]: DISPATCH }), pathEnv: PATH_ENV })
  const d = await probe.detect()
  assert.equal(d.state, 'offline')
  assert.match(d.reason ?? '', /^missing_binary：未找到 zcode-app-cli/u)
  assert.equal(runner.specs.length, 0)
})
