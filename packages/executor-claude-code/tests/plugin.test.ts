/**
 * 插件行（T020 / FR-001 / IR-001）：`name` / `inject` / `apply()`。
 *
 * `apply()` 不写 session、不注册 agent：它只用 `createClaudeAdapter` 造适配器、注册到执行器
 * 注册表，并把注销函数挂到 `ctx.effect`。这里用一个假宿主验证这条装配路径——不启 dsh 容器，
 * 也顺带锁住「注册表缺失时必须抛，而不是静默什么都不做」。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ExecutorAdapter } from '../src/index.ts'
import { CLAUDE_EXECUTOR_ID, RECLAIM_BUDGET_MS, apply, inject, name } from '../src/index.ts'
import { makeRunner } from './support/harness.ts'

interface FakeHost {
  orkestRunner: ReturnType<typeof makeRunner>
  orkestExecutors: { register(adapter: ExecutorAdapter): () => void }
  effect(callback: () => () => unknown): void
}

interface FakeHostHarness {
  readonly host: FakeHost
  readonly registered: ExecutorAdapter[]
  readonly unregistered: () => number
  readonly effects: () => number
  readonly runCleanup: () => Promise<unknown>
}

function fakeHost(): FakeHostHarness {
  const registered: ExecutorAdapter[] = []
  let unregistered = 0
  let effects = 0
  let cleanup: (() => unknown) | undefined
  const host: FakeHost = {
    orkestRunner: makeRunner(),
    orkestExecutors: {
      register(adapter) {
        registered.push(adapter)
        return () => {
          unregistered += 1
        }
      },
    },
    effect(callback) {
      effects += 1
      cleanup = callback()
    },
  }
  return {
    host,
    registered,
    unregistered: () => unregistered,
    effects: () => effects,
    runCleanup: async () => cleanup?.(),
  }
}

test('插件行：身份 + apply() 注册适配器并把注销函数挂 ctx.effect', () => {
  assert.equal(name, '@qiaozhi/orkest-executor-claude-code')
  assert.deepEqual([...inject], ['orkestRunner', 'orkestExecutors'])

  const harness = fakeHost()
  apply(harness.host as unknown as Parameters<typeof apply>[0], { cliPath: '/usr/local/bin/claude' })
  assert.equal(harness.effects(), 1, '注销必须经 ctx.effect（插件卸载时不留注册项）')
  assert.equal(harness.registered.length, 1)
  assert.equal(harness.registered[0]?.descriptor.id, CLAUDE_EXECUTOR_ID)
  assert.equal(harness.registered[0]?.descriptor.protocolFamily, 'claude_stream_json')

  harness.runCleanup()
  assert.equal(harness.unregistered(), 1)
})

test('插件行：注册表缺失时 fail loud（不得静默什么都不做）', () => {
  const harness = fakeHost()
  const broken = { ...harness.host, orkestExecutors: undefined }
  assert.throws(
    () => apply(broken as unknown as Parameters<typeof apply>[0]),
    TypeError,
    '没有注册表就必须抛：静默通过会让插件「装上了但从不出现」',
  )
})

test('F033 FR-012：插件卸载回收本插件经 runner 拉起、尚未退出的进程（可等待）', async () => {
  const harness = fakeHost()
  apply(harness.host as unknown as Parameters<typeof apply>[0], { cliPath: '/usr/local/bin/claude' })
  const adapter = harness.registered[0]!
  await adapter.open({ executionId: 'exec-1', workspace: '/tmp', prompt: 'x' })
  const proc = harness.host.orkestRunner.process
  assert.equal(proc.exited, false)
  await harness.runCleanup()
  assert.equal(proc.exited, true, '卸载时进程已被 terminate')
  assert.equal(harness.unregistered(), 1)
})

test('F033 FR-012：回收有上限——terminate 卡住时到预算即返回，不把卸载拖过 3 秒', async () => {
  const harness = fakeHost()
  apply(harness.host as unknown as Parameters<typeof apply>[0], { cliPath: '/usr/local/bin/claude' })
  await harness.registered[0]!.open({ executionId: 'exec-2', workspace: '/tmp', prompt: 'x' })
  harness.host.orkestRunner.process.terminate = () => new Promise<void>(() => {})
  const t0 = Date.now()
  await harness.runCleanup()
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= RECLAIM_BUDGET_MS - 100 && elapsed < RECLAIM_BUDGET_MS + 1000, `到预算返回（实际 ${elapsed}ms）`)
})
