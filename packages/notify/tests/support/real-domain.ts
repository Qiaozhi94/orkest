/**
 * 测试支架：在临时目录上起一套真实的 dsh storage（`dsh-storage` + `dsh-storage-json` + `dsh-storage-domain`，
 * 与 dsh-base 同配置：json 后端、per-record），不碰 `~/.dsh/storages`。
 *
 * 「重启」= 关掉这一套 Context、在同一目录上再起一套（与 core-storage、artifact 的同名支架同法；插件之间不共享测试实现，F020 照抄一份）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'

export interface DomainFacility {
  open(spec: unknown): Promise<unknown>
}

export interface RealDomain {
  readonly root: string
  readonly ctx: Context
  readonly facility: DomainFacility
  dispose(): Promise<void>
}

export async function bootRealDomain(root: string): Promise<RealDomain> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  let facility: DomainFacility | undefined
  for (let i = 0; i < 200 && facility === undefined; i++) {
    facility = ctx.get('storageDomain') as DomainFacility | undefined
    if (facility === undefined) await new Promise(r => setTimeout(r, 10))
  }
  if (facility === undefined) throw new Error('storageDomain 未就绪')
  return { root, ctx, facility, dispose: () => ctx.fiber.dispose() }
}

export async function tempDir(prefix: string): Promise<{ path: string; cleanup(): Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) }
}
