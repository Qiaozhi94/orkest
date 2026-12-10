/**
 * 测试支架：在临时目录上起一套真实的 dsh storage（`dsh-storage` + `dsh-storage-json` +
 * `dsh-storage-domain`，与 dsh-base 同配置：json 后端、per-record），不碰 `~/.dsh/storages`。
 *
 * 「重启」= 关掉这一套 Context、在同一目录上再起一套（T003 探针同法）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'

import type { DomainFacilityLike } from '../../src/index.ts'

export interface RealDomain {
  readonly root: string
  /** 底层 Cordis Context（订阅 `domain/changed` 等上游事件用）。 */
  readonly ctx: Context
  readonly facility: DomainFacilityLike
  dispose(): Promise<void>
}

export async function bootRealDomain(root: string): Promise<RealDomain> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  let facility: DomainFacilityLike | undefined
  for (let i = 0; i < 200 && facility === undefined; i++) {
    facility = ctx.get('storageDomain') as DomainFacilityLike | undefined
    if (facility === undefined) await new Promise(r => setTimeout(r, 10))
  }
  if (facility === undefined) throw new Error('storageDomain 未就绪')
  return { root, ctx, facility, dispose: () => ctx.fiber.dispose() }
}

export async function tempRoot(): Promise<{ root: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'orkest-core-storage-'))
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) }
}
