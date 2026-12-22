/**
 * F055 T008 / §5 / §7：路径核验器（手选/自动发现/文件身份/覆盖优先级冲突）与各 CLI 凭据撤销适配器（全隔离替身，不碰真实目录与真实 Claude）。
 */

import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createCliCredentialCleaner, createLocalPathVerifier } from '../src/logic.ts'
import type { CliAccountRecord } from '@qiaozhi/orkest-core-storage'

const NOW = () => '2026-12-20T08:00:00.000Z'

function makeAccount(over: Partial<CliAccountRecord> = {}): CliAccountRecord {
  return {
    record_id: `${over.family_id ?? 'codex'}:${over.account_id ?? 'work'}`,
    family_id: over.family_id ?? 'codex',
    account_id: over.account_id ?? 'work',
    executor_id: over.executor_id ?? 'codex',
    profile_name: over.profile_name ?? '工作号',
    deployment: over.deployment ?? 'cloud',
    requires_reauth: false,
    updated_at: NOW(),
    ...over,
  }
}

test('F055 路径核验器：严格手选校验存在/权限/文件身份、替换文件使身份变化、检测优先级冲突与自动发现', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-f055-path-'))
  try {
    const binPath = join(dir, 'fake-opencode')
    const nonExec = join(dir, 'not-exec')
    writeFileSync(binPath, '#!/bin/sh\necho opencode 2.2.1\n')
    chmodSync(binPath, 0o755)
    writeFileSync(nonExec, 'hello')
    chmodSync(nonExec, 0o644)

    const verifier = createLocalPathVerifier({
      env: { PATH: dir },
      runProbe: async argv => ({ exitCode: 0, stdout: `${argv[0]} 2.2.1\n`, stderr: '' }),
    })

    // 1. 原生 dsh-native 不支持自定义路径
    const nativeRes = await verifier.verify({ runtimeId: 'local', familyId: 'dsh-native', mode: 'manual', path: binPath })
    assert.equal(nativeRes.ok, false)
    assert.equal(nativeRes.code, 'unsupported')

    // 2. 相对路径与不存在路径拒绝（绝不静默回退 PATH）
    const relRes = await verifier.verify({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: 'fake-opencode' })
    assert.equal(relRes.ok, false)
    assert.equal(relRes.code, 'not_found')

    const nonExecRes = await verifier.verify({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: nonExec })
    assert.equal(nonExecRes.ok, false)
    assert.equal(nonExecRes.code, 'not_executable')

    // 3. 有效手选可执行文件返回 canonicalPath、fileIdentity 与版本号
    const ok1 = await verifier.verify({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: binPath })
    assert.equal(ok1.ok, true)
    assert.equal(ok1.version, '2.2.1')
    assert.ok(ok1.fileIdentity && ok1.fileIdentity.length > 0)

    // 同路径文件被替换 → fileIdentity 立即变化（使旧 token 失效）
    writeFileSync(binPath, '#!/bin/sh\necho opencode 2.3.0-replaced-longer\n')
    const ok2 = await verifier.verify({ runtimeId: 'local', familyId: 'opencode', mode: 'manual', path: binPath })
    assert.equal(ok2.ok, true)
    assert.notEqual(ok2.fileIdentity, ok1.fileIdentity)

    // 4. 更高优先级配置冲突（如 executor-codex.cliPath）明确报 priority_conflict
    const conflictVerifier = createLocalPathVerifier({
      overridePathFor: fid => fid === 'codex' ? { source: 'executor-codex.cliPath', path: '/opt/other/codex' } : undefined,
    })
    const conflict = await conflictVerifier.verify({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: binPath })
    assert.equal(conflict.ok, false)
    assert.equal(conflict.code, 'priority_conflict')
    assert.match(conflict.reason ?? '', /executor-codex\.cliPath/)

    // 5. 自动发现缺二进制时明确报 not_found（给出安装与手选指引）
    const autoMissing = await verifier.verify({ runtimeId: 'local', familyId: 'opencode', mode: 'auto' })
    assert.equal(autoMissing.ok, false)
    assert.equal(autoMissing.code, 'not_found')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('F055 凭据清除器：外部环境变量仅列名称不泄值、目标换绑拦截、五大 CLI 肯定退出与 agy 保留历史', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkest-f055-clean-'))
  try {
    // 1. 外部环境变量存在时只列变量名，绝不泄露值，也不判为 verified_signed_out
    const secretVal = 'fixture-only-env-value'
    const envCleaner = createCliCredentialCleaner({ now: NOW, env: { OPENAI_API_KEY: secretVal } })
    const codexAcc = makeAccount({ family_id: 'codex', binding_dir: join(dir, 'codex-iso') })
    const stamp = await envCleaner.readBindingStamp!(codexAcc)
    assert.ok(!stamp!.includes(secretVal), '绑定戳绝不能包含凭据正文')
    const extRes = await envCleaner.revokeAndVerify(codexAcc, { familyId: 'codex', opId: 'op1', generation: 1, expectedStamp: stamp })
    assert.equal(extRes.outcome, 'manual_required')
    assert.match(extRes.reason, /OPENAI_API_KEY/)
    assert.ok(!extRes.reason.includes(secretVal), '原因绝不能泄露环境变量值')
    assert.ok(!(extRes.manualSteps ?? '').includes(secretVal))

    // 2. 目标换绑（expectedStamp 不匹配）直接返回 target_changed 且不执行任何命令
    let called = false
    const driftCleaner = createCliCredentialCleaner({
      now: NOW,
      env: {},
      runCommand: async () => { called = true; return { exitCode: 0, stdout: 'Not logged in', stderr: '' } },
    })
    const driftRes = await driftCleaner.revokeAndVerify(codexAcc, { familyId: 'codex', opId: 'op2', generation: 1, expectedStamp: 'bstamp_old_other' })
    assert.equal(driftRes.outcome, 'target_changed')
    assert.equal(called, false)

    // 3. Codex：肯定未登录 → verified_signed_out；模糊输出 → unknown
    const codexOk = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async spec => spec.argv.includes('status') ? { exitCode: 0, stdout: 'Not logged in', stderr: '' } : { exitCode: 0, stdout: '', stderr: '' },
    })
    const rCodexOk = await codexOk.revokeAndVerify(codexAcc, { familyId: 'codex', opId: 'op3', generation: 1 })
    assert.equal(rCodexOk.outcome, 'verified_signed_out')

    const codexUnknown = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    })
    const rCodexUnk = await codexUnknown.revokeAndVerify(codexAcc, { familyId: 'codex', opId: 'op4', generation: 1 })
    assert.equal(rCodexUnk.outcome, 'unknown')

    // 4. Claude Code：默认 SOP 暂停 → manual_required；替身启用时需显式 loggedIn: false
    const claudeAcc = makeAccount({ family_id: 'claude-code', account_id: 'c1', executor_id: 'claude-code' })
    const claudePaused = createCliCredentialCleaner({ now: NOW, env: {} })
    assert.equal((await claudePaused.revokeAndVerify(claudeAcc, { familyId: 'claude-code', opId: 'op5', generation: 1 })).outcome, 'manual_required')

    const claudeStub = createCliCredentialCleaner({
      now: NOW, env: {}, realClaudePaused: false,
      runCommand: async spec => spec.argv.includes('status') ? { exitCode: 0, stdout: '{"loggedIn":false}', stderr: '' } : { exitCode: 0, stdout: '', stderr: '' },
    })
    assert.equal((await claudeStub.revokeAndVerify(claudeAcc, { familyId: 'claude-code', opId: 'op6', generation: 1 })).outcome, 'verified_signed_out')

    // 5. agy：仅删 3 个目标令牌文件、保留历史会话文件，并要求明确 -32000 认证拒绝；keyringAuth → manual_required
    const agyDir = join(dir, 'agy-iso')
    mkdirSync(join(agyDir, 'antigravity-cli'), { recursive: true })
    mkdirSync(join(agyDir, 'cache'), { recursive: true })
    mkdirSync(join(agyDir, 'history'), { recursive: true })
    writeFileSync(join(agyDir, 'antigravity-cli/antigravity-oauth-token'), 'tok')
    writeFileSync(join(agyDir, 'cache/acp-auth-state.json'), '{}')
    writeFileSync(join(agyDir, 'history/session-keep.jsonl'), '{"keep":true}\n')
    const agyAcc = makeAccount({ family_id: 'agy', account_id: 'a1', executor_id: 'agy:a1', binding_dir: agyDir })

    const agyCleaner = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 1, stdout: '', stderr: '-32000 Authentication required' }),
    })
    const rAgy = await agyCleaner.revokeAndVerify(agyAcc, { familyId: 'agy', opId: 'op7', generation: 1 })
    assert.equal(rAgy.outcome, 'verified_signed_out')
    assert.equal(existsSync(join(agyDir, 'antigravity-cli/antigravity-oauth-token')), false, '目标令牌文件应被定向移除')
    assert.equal(existsSync(join(agyDir, 'history/session-keep.jsonl')), true, '历史会话文件必须完整保留')

    const agyKeyring = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 0, stdout: 'authMode: keyringAuth', stderr: '' }),
    })
    assert.equal((await agyKeyring.revokeAndVerify(agyAcc, { familyId: 'agy', opId: 'op8', generation: 1 })).outcome, 'manual_required')

    // 6. OpenCode：仅 0 credentials 不足以排除外部来源 → manual_required；明确 external_sources: none 才 verified_signed_out
    const ocAcc = makeAccount({ family_id: 'opencode', account_id: 'o1', executor_id: 'opencode' })
    const ocOnlyEmpty = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 0, stdout: '0 credentials', stderr: '' }),
    })
    assert.equal((await ocOnlyEmpty.revokeAndVerify(ocAcc, { familyId: 'opencode', opId: 'op9', generation: 1 })).outcome, 'manual_required')

    const ocVerified = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 0, stdout: '0 credentials\nexternal_sources: none', stderr: '' }),
    })
    assert.equal((await ocVerified.revokeAndVerify(ocAcc, { familyId: 'opencode', opId: 'op10', generation: 1 })).outcome, 'verified_signed_out')

    // 7. zcode & dsh-native
    const zAcc = makeAccount({ family_id: 'zcode', account_id: 'z1', executor_id: 'zcode' })
    const zVerified = createCliCredentialCleaner({
      now: NOW, env: {},
      runCommand: async () => ({ exitCode: 0, stdout: 'oauth_signed_out', stderr: '' }),
    })
    assert.equal((await zVerified.revokeAndVerify(zAcc, { familyId: 'zcode', opId: 'op11', generation: 1 })).outcome, 'verified_signed_out')

    const nativeAcc = makeAccount({ family_id: 'dsh-native', account_id: 'default', executor_id: 'dsh-native' })
    assert.equal((await zVerified.revokeAndVerify(nativeAcc, { familyId: 'dsh-native', opId: 'op12', generation: 1 })).outcome, 'failed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
