/**
 * T025 回归 — Cordis 服务跨上下文访问：**服务类不得使用 `#private` 字段**。
 *
 * 实测来源：把五个包装进 `orkest-f002` profile 启动后，两个适配器的能力探测都报
 * `Cannot read private member #structuralSeam from an object whose class did not declare it`。
 * 原因是 Cordis 给别的 ctx 的是服务的 shadow 代理，而 JS 的 `#` 私有字段在代理下不可达
 * （`this` 是代理而不是实例）。upstream 的 Service 子类一律用 TS `private`，本包跟随同一约定。
 *
 * 这里用 `Proxy` 复刻同一访问形态：字段若是 `#private`，这个用例会当场变红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'

import { LocalRunnerService } from '../src/service.ts'

/** 复刻 Cordis shadow 的访问形态：代理转发 get，方法以代理为 `this` 被调用。 */
function shadowOf<T extends object>(service: T): T {
  return new Proxy(service, {
    get: (target, property, receiver) => Reflect.get(target, property, receiver),
  }) as T
}

test('T025：服务方法经 shadow 代理调用不得抛（#private 字段会在这里炸）', async () => {
  const ctx = new Context()
  new LocalSubprocessRuntime(ctx)
  const service = new LocalRunnerService(ctx, {})
  const shadow = shadowOf(service)

  assert.equal(shadow.runtimeId, 'local')
  const child = shadow.spawn({
    argv: [process.execPath, '-e', 'process.stdout.write("ok\\n")'],
    cwd: process.cwd(),
  })
  const lines: string[] = []
  for await (const line of child.lines) lines.push(line)
  await child.exit
  assert.deepEqual(lines, ['ok'])
  await service.disposeAll()
})

test('T025：disposeAll 经影子代理同样可用（插件卸载路径也走服务访问）', async () => {
  const ctx = new Context()
  new LocalSubprocessRuntime(ctx)
  const service = new LocalRunnerService(ctx, {})
  const shadow = shadowOf(service)
  await assert.doesNotReject(() => shadow.disposeAll())
})
