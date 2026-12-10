/**
 * F033 T004（`FR-005` / `AC-005`）—— 检测映射与版本解析的**行为基线**。
 *
 * D-015 把这几个纯函数从插件 `runner-local` 迁到库包 `orkest-cli-detection`；按 SOP §1「重构前先测行为基线」，
 * 迁移前先在 `runner-local/tests/` 写下「应有行为」并跑过一次（提交 84b287b），迁移时整个文件随函数搬到这里，**import 路径不变**（都是 `../src/index.ts`），
 * 同一组断言全部通过才算迁完。断言写的是期望值本身（字面量），不从被测函数反推。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  detectionFailure,
  detectionToProbe,
  detectionToRuntimeInfo,
  failureClassOf,
  formatVersion,
  parseVersion,
  satisfiesVersionRange,
  versionWarningFor,
} from '../src/index.ts'
import type { CliDetection } from '../src/index.ts'

const ONLINE: CliDetection = { executorId: 'codex', state: 'online', path: '/usr/bin/codex', version: '0.157.1', observedAt: 1000 }
const OFFLINE: CliDetection = { executorId: 'codex', state: 'offline', reason: 'missing_binary：找不到 codex', observedAt: 2000 }

// ------------------------------------------------ 版本解析

test('baseline: parseVersion 从任意 CLI 输出里取第一个版本号', () => {
  assert.deepEqual(parseVersion('codex-cli 0.157.1'), { major: 0, minor: 157, patch: 1 })
  assert.deepEqual(parseVersion('v24.20.0'), { major: 24, minor: 20, patch: 0 })
  assert.deepEqual(parseVersion('2.1.280 (Claude Code)'), { major: 2, minor: 1, patch: 280 })
  assert.deepEqual(parseVersion('1.2'), { major: 1, minor: 2, patch: 0 })
  assert.deepEqual(parseVersion('dsh 0.1.6-alpha.2'), { major: 0, minor: 1, patch: 6, prerelease: 'alpha.2' })
  assert.equal(parseVersion('no version here'), undefined)
})

test('baseline: formatVersion 归一化为 x.y.z[-pre]', () => {
  assert.equal(formatVersion({ major: 1, minor: 2, patch: 3 }), '1.2.3')
  assert.equal(formatVersion({ major: 0, minor: 1, patch: 6, prerelease: 'alpha.2' }), '0.1.6-alpha.2')
})

test('baseline: satisfiesVersionRange 支持多比较项与 || 备选，预发布低于同号正式版', () => {
  assert.equal(satisfiesVersionRange('0.157.1', '>=0.150.0 <0.200.0'), true)
  assert.equal(satisfiesVersionRange('0.149.9', '>=0.150.0 <0.200.0'), false)
  assert.equal(satisfiesVersionRange('0.200.0', '>=0.150.0 <0.200.0'), false)
  assert.equal(satisfiesVersionRange('1.0.0', '<0.5.0 || >=1.0.0'), true)
  assert.equal(satisfiesVersionRange('0.7.0', '<0.5.0 || >=1.0.0'), false)
  assert.equal(satisfiesVersionRange('1.0.0-alpha.1', '>=1.0.0'), false)
  assert.equal(satisfiesVersionRange('1.0.0', '=1.0.0'), true)
  assert.equal(satisfiesVersionRange('1.0.0', '1.0.0'), true)
  assert.equal(satisfiesVersionRange({ major: 2, minor: 0, patch: 0 }, '>1.9.9 <=2.0.0'), true)
})

test('baseline: satisfiesVersionRange 范围或版本写错时抛，不静默返回 true', () => {
  assert.throws(() => satisfiesVersionRange('garbage', '>=1.0.0'), /无法解析版本号/)
  assert.throws(() => satisfiesVersionRange('1.0.0', '>=abc'), /无法解析版本范围里的比较项/)
  assert.throws(() => satisfiesVersionRange('1.0.0', '  ||  '), /版本范围为空/)
})

test('baseline: versionWarningFor 在范围内为 undefined，范围外给 incompatible_version 告警', () => {
  assert.equal(versionWarningFor('0.157.1', '>=0.150.0 <0.200.0', 'codex'), undefined)
  assert.equal(
    versionWarningFor('0.140.0', '>=0.150.0 <0.200.0', 'codex'),
    'incompatible_version：codex 版本 0.140.0 不在已验证范围 >=0.150.0 <0.200.0 内；仍按该 CLI 自身协议运行，但结论未经本仓验证',
  )
})

// ------------------------------------------------ 探测结论 → 契约

test('baseline: failureClassOf 取离线原因首段；不认识的首段归 protocol；版本告警单独成类', () => {
  assert.equal(failureClassOf(OFFLINE), 'missing_binary')
  assert.equal(failureClassOf({ ...OFFLINE, reason: 'not_signed_in：未登录' }), 'not_signed_in')
  assert.equal(failureClassOf({ ...OFFLINE, reason: '奇怪的原因' }), 'protocol')
  assert.equal(failureClassOf({ executorId: 'codex', state: 'offline', observedAt: 1 }), 'protocol')
  assert.equal(failureClassOf(ONLINE), undefined)
  assert.equal(failureClassOf({ ...ONLINE, versionWarning: 'incompatible_version：旧' }), 'incompatible_version')
})

test('baseline: detectionFailure 在线且版本正常为 undefined，否则给结构化失败', () => {
  assert.equal(detectionFailure(ONLINE), undefined)
  const offline = detectionFailure(OFFLINE)
  assert.equal(offline?.class, 'missing_binary')
  assert.equal(offline?.message, 'missing_binary：找不到 codex')
  const noReason = detectionFailure({ executorId: 'codex', state: 'offline', observedAt: 1 })
  assert.equal(noReason?.class, 'protocol')
  assert.equal(noReason?.message, 'codex 离线')
  const warned = detectionFailure({ ...ONLINE, versionWarning: 'incompatible_version：旧版本' })
  assert.equal(warned?.class, 'incompatible_version')
  assert.equal(warned?.message, 'incompatible_version：旧版本')
})

test('baseline: detectionToRuntimeInfo 离线只带原因；在线带路径 / 版本 / 告警与 extras', () => {
  assert.deepEqual(detectionToRuntimeInfo(OFFLINE, 'local'), {
    executorId: 'codex', runtimeId: 'local', state: 'offline', reason: 'missing_binary：找不到 codex', observedAt: 2000,
  })
  assert.deepEqual(detectionToRuntimeInfo({ executorId: 'x', state: 'offline', observedAt: 3 }, 'local'), {
    executorId: 'x', runtimeId: 'local', state: 'offline', reason: '未知离线原因', observedAt: 3,
  })
  assert.deepEqual(detectionToRuntimeInfo(ONLINE, 'local'), {
    executorId: 'codex', runtimeId: 'local', state: 'online', cliPath: '/usr/bin/codex', cliVersion: '0.157.1', observedAt: 1000,
  })
  assert.deepEqual(
    detectionToRuntimeInfo({ ...ONLINE, versionWarning: 'w' }, 'local', { availableModels: ['gpt-5'], auth: { state: 'signed_in' } as never }),
    {
      executorId: 'codex', runtimeId: 'local', state: 'online', cliPath: '/usr/bin/codex', cliVersion: '0.157.1', versionWarning: 'w',
      availableModels: ['gpt-5'], auth: { state: 'signed_in' }, observedAt: 1000,
    },
  )
})

test('baseline: detectionToProbe 带能力位与理由；离线带 offlineReason', () => {
  assert.deepEqual(detectionToProbe(ONLINE, { stop: true }, { stop: '协议支持' }), {
    executorId: 'codex', state: 'online', capabilities: { stop: true }, reasons: { stop: '协议支持' }, observedAt: 1000,
  })
  assert.deepEqual(detectionToProbe(OFFLINE), {
    executorId: 'codex', state: 'offline', offlineReason: 'missing_binary：找不到 codex', capabilities: {}, reasons: {}, observedAt: 2000,
  })
})

test('baseline: detectionToProbe 探测专属能力位没有证据即抛', () => {
  assert.throws(() => detectionToProbe(ONLINE, { approvals_active: true }), /approvals_active 只能由运行时探测置位/)
  assert.doesNotThrow(() => detectionToProbe(ONLINE, { approvals_active: true }, { approvals_active: '本机实测' }))
})
