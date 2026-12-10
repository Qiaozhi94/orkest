/**
 * BUG-20261110002 —— OpenCode 2.2 的 `auth list` 改成表格行（「<名称>  <类型>  stored」，无凭据时「No authenticated integrations」），
 * 没有 2.1 的「└  N credentials」计数行；两种格式都要解析出登录态。固件取自 opencode 2.2.5 实测（2026-11-10）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseAuthList } from '../src/account.ts'
import { VERIFIED_RANGES, judgeVersion } from '../src/index.ts'

const V22_SIGNED_IN = 'HeiyuCode      API key                     stored\nOpenDesign Go  API key                     stored\n'
const V22_SIGNED_OUT = 'No authenticated integrations\n'

test('2.2 表格行：有 stored 行即已登录；全是 API key → api_key', () => {
  assert.deepEqual(parseAuthList(V22_SIGNED_IN), { mode: 'api_key', state: 'signed_in' })
  assert.deepEqual(parseAuthList('\u001b[1mGitHub Copilot  OAuth   stored\u001b[0m\n'), { mode: 'cli_login', state: 'signed_in' })
})

test('2.2「No authenticated integrations」→ 未登录', () => {
  assert.deepEqual(parseAuthList(V22_SIGNED_OUT), { mode: 'cli_login', state: 'signed_out' })
})

test('2.1 计数行格式照旧；认不出的输出仍返回 undefined（不假装已登录）', () => {
  assert.deepEqual(parseAuthList('\u001b[0m\n┌  Credentials\n│\n└  0 credentials\n'), { mode: 'cli_login', state: 'signed_out' })
  assert.equal(parseAuthList('something unexpected\n'), undefined)
})

test('已验证范围放宽到 2.2.x（2.2.5 跑过 F040 T013 全套）；2.3.0 起仍告警', () => {
  assert.equal(VERIFIED_RANGES[2], '>=2.0.32 <2.3.0')
  const v225 = judgeVersion('2.2.5')
  assert.equal(v225.ok && v225.warning, undefined)
  const v230 = judgeVersion('2.3.0')
  assert.ok(v230.ok && typeof v230.warning === 'string')
})
