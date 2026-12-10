/**
 * F016 T033 e2e 暴露（真实宿主里验收视图恒报 `capability_unsupported`）：Cordis 经代理把服务交给调用方，**代理上读到的属性若是服务，
 * 会被重新绑定到读它的 ctx**。浏览器经网关调本插件的 Remote → 取 `orkestEvidence` 服务 → 服务里存的 `orkestCapabilityApi` 被绑到
 * 网关的 ctx，Core 按调用方 fiber 判定 owner 时就不是本插件。服务必须让 Core 入口始终以本插件 `apply` 的 ctx 调用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context, Service } from '@deepseek-ai/cordis'

import { OrkestEvidence } from '../src/service.ts'
import { memoryRuntime } from './support/runtime.ts'

/** 记录调用方 ctx 的「Core 入口」替身（与 OrkestCapabilityApi 同样读 `this.ctx`）。 */
class FakeCapabilityApi extends Service {
  readonly callers: Context[] = []
  constructor(ctx: Context) { super(ctx, 'fakeCapabilityApi') }
  async dispatchesOf(_taskId: string): Promise<readonly never[]> { this.callers.push(this.ctx); return [] }
}

test('经别的 ctx 取到插件服务再调用：Core 入口看到的调用方仍是插件自己的 ctx', async () => {
  const root = new Context()
  root.plugin(FakeCapabilityApi as never, {} as never)
  const rt = await memoryRuntime()
  let pluginCtx: Context | undefined
  root.plugin({
    name: 'evidence-like', inject: ['fakeCapabilityApi'],
    apply: (ctx: Context) => {
      pluginCtx = ctx
      ctx.plugin(OrkestEvidence as never, { rt, api: (ctx as unknown as { fakeCapabilityApi: unknown }).fakeCapabilityApi } as never)
    },
  } as never, {} as never)
  let gatewayCtx: Context | undefined
  root.plugin({ name: 'gateway-like', inject: ['orkestEvidence'], apply: (ctx: Context) => { gatewayCtx = ctx } } as never, {} as never)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(pluginCtx !== undefined && gatewayCtx !== undefined, '两个插件都已激活')
  const svc = (gatewayCtx as unknown as { orkestEvidence: OrkestEvidence }).orkestEvidence
  await svc.view({ taskId: 'tsk_1' })
  const api = (root as unknown as { fakeCapabilityApi: FakeCapabilityApi }).fakeCapabilityApi
  const seen = api.callers.at(-1)
  assert.ok(seen !== undefined)
  // 比身份（布尔）：断言失败时 node:test 打印 Cordis 代理会触发它的属性守卫，报不出有用的差异。
  assert.equal(seen.fiber === gatewayCtx.fiber, false, '调用方不应是取服务的网关 ctx')
  assert.equal(seen.fiber === pluginCtx.fiber, true, '调用方 fiber 应是插件 apply 的 ctx')
})
