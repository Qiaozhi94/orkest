/**
 * F035 T005（FR-009 / AC-010）：设了隔离的 `DSH_HOME` 时，e2e / 冒烟 helper 的 profile 创建、链接、启动全落在该目录下——
 * 日用 home（`~/.dsh`）不新增任何条目，全局 `settings.yaml` 字节不变。
 *
 * 只在 `DSH_HOME` 已设且不是日用 home 时跑（`DSH_HOME=$(mktemp -d) ORKEST_E2E=1 npm run test:e2e`）。
 * 日用 dsh 可能同时在跑、往自己的数据目录里写，所以只比对日用 home 顶层与 `profiles/` 的条目集合，不比对整棵树。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { SKIP } from './support/orkest.ts'
import { DSH_HOME, E2E_PROFILE, startDsh } from './support/dsh.ts'

const DAILY = join(homedir(), '.dsh')
const isolated = process.env.DSH_HOME !== undefined && resolve(process.env.DSH_HOME) !== resolve(DAILY)
const skip = SKIP ?? (isolated ? undefined : '未设隔离的 DSH_HOME（与日用 ~/.dsh 不同的目录）')

const entries = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : [])
const sha = (file: string): string | undefined => (existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : undefined)

test('隔离 DSH_HOME：起停一次 dsh，日用 home 不新增条目、全局 settings.yaml 字节不变，profile 建在隔离 home 下', { skip }, async () => {
  const before = { top: entries(DAILY), profiles: entries(join(DAILY, 'profiles')), settings: sha(join(DAILY, 'settings.yaml')) }
  const dsh = await startDsh()
  try {
    assert.match(dsh.log(), /\[orkest\] core-service ready/)
  } finally {
    await dsh.stop()
  }
  assert.ok(existsSync(join(DSH_HOME, 'profiles', E2E_PROFILE, 'package.json')), 'e2e profile 应建在隔离 home 下')
  assert.deepEqual(entries(DAILY), before.top, '日用 home 顶层不得新增条目')
  assert.deepEqual(entries(join(DAILY, 'profiles')), before.profiles, '日用 home 的 profiles 不得新增条目')
  assert.equal(sha(join(DAILY, 'settings.yaml')), before.settings, '日用全局 settings.yaml 字节不变')
})
