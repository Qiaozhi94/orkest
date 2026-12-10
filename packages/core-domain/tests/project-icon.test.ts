/**
 * F042 T008（`FR-009`、`IR-004`）—— 项目图标判定：恰好一个字素、且整体匹配 Unicode RGI emoji。前后端共用这一个函数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isProjectIcon } from '../src/index.ts'

test('合法：单个 emoji、带肤色修饰、ZWJ 序列、旗帜、键帽', () => {
  for (const icon of ['🚀', '📦', '👍🏽', '👩‍💻', '🏳️‍🌈', '🇨🇳', '1️⃣', '❤️']) assert.equal(isProjectIcon(icon), true, icon)
})

test('非法：空、普通文字、两个 emoji、emoji 加文字、带空白、非 RGI 写法、非字符串', () => {
  for (const icon of ['', 'A', '项', '🚀🚀', '🚀a', ' 🚀', '🚀 ', '#', '1', '❤', '‍']) assert.equal(isProjectIcon(icon), false, JSON.stringify(icon))
  for (const icon of [undefined, null, 1, {}]) assert.equal(isProjectIcon(icon), false, String(icon))
})
