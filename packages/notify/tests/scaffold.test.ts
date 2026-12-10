/**
 * F020 T006 前的骨架：插件身份与共享类型的缺省值锁定（name / inject 改名 = dsh 配置里的行静默失配）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_SETTINGS, NOTIFY_KINDS, inject, name } from '../src/index.ts'

test('插件名与必需依赖', () => {
  assert.equal(name, 'orkest-notify')
  assert.deepEqual([...inject], ['storageDomain', 'orkestAttention'])
})

test('缺省配置：两个渠道与四类全开、桌面正文最简', () => {
  assert.equal(DEFAULT_SETTINGS.inApp, true)
  assert.equal(DEFAULT_SETTINGS.desktop, true)
  assert.equal(DEFAULT_SETTINGS.desktopDetail, 'minimal')
  for (const kind of NOTIFY_KINDS) assert.equal(DEFAULT_SETTINGS.kinds[kind], true)
})
