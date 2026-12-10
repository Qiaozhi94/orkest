/**
 * F041 T015 开发中补充（2026-11-10，主会话裁决）—— 同步过来的 provider，`apiKeyEnv` 的值取自启动环境变量时，运行时面原生页
 * 写一条执行器说明（不把该 provider 标成不可用）：dsh 的 `ctx.subprocess` 在子进程里清掉名字像凭据的变量（design §2.3「凭据」），
 * 原生成员只能从 `.credentials.yaml` / `.env` 解析 key。
 *
 * 判定**只用不带值的来源信息**（`ctx.credentials.describe` 的生效层 `source`；dsh 0.2.1 `credentials-local` 的层名 `env` / `file` /
 * `project-env` / `user-env`），从不取值、不读 `.credentials.yaml` 的内容（#9）。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'

import { ENV_ONLY_KEY_NOTE, createDshNativeAdapter } from '../src/index.ts'
import type { DshNativeAdapterHandle } from '../src/index.ts'
import { FakeDshRunner, dshSandbox } from './support/fake-dsh.ts'
import type { DshSandbox } from './support/fake-dsh.ts'

const boxes: DshSandbox[] = []
const handles: DshNativeAdapterHandle[] = []
after(async () => { await Promise.all(handles.map(h => h.disposeProcesses())); for (const b of boxes) b.cleanup() })

/** 来源层替身：只给 `describe`（结构上没有值的位置）；记下被问过的引用名。 */
function describer(layers: Readonly<Record<string, string | undefined>>) {
  const asked: string[] = []
  return {
    asked,
    describe: async (ref: string) => {
      asked.push(ref)
      const source = layers[ref]
      return source === undefined ? { configured: false, writable: true } : { configured: true, source, writable: source !== 'env' }
    },
  }
}

function setup(credentials: ReturnType<typeof describer> | undefined) {
  const box = dshSandbox()
  boxes.push(box)
  const runner = new FakeDshRunner()
  const handle = createDshNativeAdapter({ runner, owner: { name: 'orkest', home: box.home }, entryInputs: { hostEntry: box.bin, env: {}, node: '/usr/bin/node' }, ...(credentials === undefined ? {} : { credentials: () => credentials }) })
  handles.push(handle)
  return { box, handle, runner }
}

test('apiKeyEnv 取自启动环境变量（describe 的生效层 = env）→ 执行器说明写明；provider 仍在线、组合照常可派', async () => {
  const credentials = describer({ FAKE_PROBE_KEY: 'env' })
  const { handle } = setup(credentials)
  const probe = await handle.profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  const info = await handle.profile.runtimeInfo(probe)
  const note = ENV_ONLY_KEY_NOTE('fake-probe')
  assert.equal(note, 'fake-probe 的 key 取自启动环境变量；dsh 成员进程读不到环境变量（dsh 会在子进程里清掉），若未在 dsh 设置里保存该 key，派给它会失败')
  assert.ok(info.executorNotes?.includes(note), JSON.stringify(info.executorNotes))
  assert.ok(info.availableModels?.some(m => m.startsWith('fake-probe/')), '不把该 provider 标成不可用')
  assert.deepEqual(credentials.asked, ['FAKE_PROBE_KEY'], '只问同步过来的 provider 的 apiKeyEnv（带字面密钥而被跳过的 provider 不问）')
})

test('生效层不是 env（.credentials.yaml / 项目或 home .env / 未配置）→ 不写这条说明', async () => {
  for (const source of ['file', 'project-env', 'user-env', undefined]) {
    const { handle } = setup(describer({ FAKE_PROBE_KEY: source }))
    const probe = await handle.profile.probe()
    const info = await handle.profile.runtimeInfo(probe)
    assert.equal((info.executorNotes ?? []).some(n => n.includes('取自启动环境变量')), false, String(source))
  }
})

test('宿主没有凭据服务 / describe 抛错 → 不写说明、不影响探测（只是少一条提示）', async () => {
  const none = setup(undefined)
  const probe = await none.handle.profile.probe()
  assert.equal(probe.state, 'online', probe.offlineReason)
  assert.equal(((await none.handle.profile.runtimeInfo(probe)).executorNotes ?? []).some(n => n.includes('取自启动环境变量')), false)
  const broken = setup({ asked: [], describe: async () => { throw new Error('boom') } })
  const probe2 = await broken.handle.profile.probe()
  assert.equal(probe2.state, 'online', probe2.offlineReason)
  assert.equal(((await broken.handle.profile.runtimeInfo(probe2)).executorNotes ?? []).some(n => n.includes('取自启动环境变量')), false)
})
