/**
 * F013 T011（`FR-007`、`IR-003`、`AC-007`）—— 通知插件的配置可在 dsh 设置「通知」页改、改了对之后的提醒立即生效（不重启）。
 *
 * - 四个字段（两个渠道、类型开关、桌面正文）都是 volatile（dsh 只写 volatile 字段）；`kinds` 整个对象 volatile，写入路径 `kinds.<类>` 在它下面；
 * - `settingsOf` 读 volatile 现值；`activate` 交给 hub 与 Watcher 的是每次现算的 getter（它们每次判定都调）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Config, settingsOf } from '../src/config.ts'

test('Config：inApp / desktop / kinds / desktopDetail 都是 volatile', () => {
  const set = Config({ inApp: false, desktop: true, kinds: { decide: false }, desktopDetail: 'title' } as never)
  for (const key of ['inApp', 'desktop', 'kinds', 'desktopDetail'] as const) assert.equal(typeof (set[key] as { get?: unknown }).get, 'function', key)
})

test('settingsOf 读现值：改了之后下一次判定读到新值；缺项按缺省', () => {
  let decide = true
  let inApp = true
  const config = { inApp: { get: () => inApp }, kinds: { get: () => ({ decide }) } }
  assert.equal(settingsOf(config as never).kinds.decide, true)
  assert.equal(settingsOf(config as never).inApp, true)
  decide = false
  inApp = false
  assert.equal(settingsOf(config as never).kinds.decide, false)
  assert.equal(settingsOf(config as never).inApp, false)
  assert.equal(settingsOf(config as never).kinds.approval, true, '没给的类按缺省')
  assert.deepEqual(settingsOf(undefined), settingsOf({} as never))
})

test('activate：hub 与 Watcher 拿到的是每次现算的 settings（结构断言：不在激活时算一次）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /const settings = settingsOf\(config\)/u, '激活时算一次就定格了')
  assert.match(src, /settings: \(\) => settingsOf\(config\)/u)
})
