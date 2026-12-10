/**
 * F041 T016b（`FR-009`, `AC-009`）—— 用真实 provider 的失败文本校准失败分类（design §4「失败」第二步）。
 *
 * 样本夹具在 `spikes/dsh-native-member-probe/evidence/t016b-*`（采集脚本 `predev/t016b-auth-capture.mjs`：隔离 `DSH_HOME`、私有 acp
 * profile、opendesign-go 网关，**故意写错的 key**，不读 `~/.dsh`、不用真实 key）。
 * - 认证失败（401 invalid_api_key，2026-11-10 实采）：不是限流 → 不可重试的执行器失败（`protocol`），provider 文本原样、不给 resetsAt。
 * - 429 / 欠费：正常额度下拿不到真实文本 —— deferred（用户 2026-11-10：在日用中出现时校准），本文件届时补样本。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { promptFailureOf } from '../src/index.ts'

interface Sample { readonly case: string; readonly error: { readonly code: number; readonly message: string } }
const sample = (name: string): Sample => JSON.parse(readFileSync(new URL(`./fixtures/evidence/${name}`, import.meta.url), 'utf8')) as Sample

test('T016b 真实认证失败（opendesign-go 401 invalid_api_key）→ protocol，provider 文本原样、去掉 dsh 外壳，不判限流、不给恢复时刻', () => {
  const s = sample('t016b-auth-401-opendesign-go.json')
  assert.equal(s.error.code, -32603)
  const failure = promptFailureOf(s.error, Date.parse('2026-11-10T08:00:00Z'))
  assert.equal(failure.code, 'protocol')
  assert.equal(failure.resetsAt, undefined)
  assert.match(failure.message, /401: \{"code":"invalid_api_key"/u)
  assert.doesNotMatch(failure.message, /^Internal error: turn failed:/u)
})
