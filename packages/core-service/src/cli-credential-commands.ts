/**
 * F055（FR-004 / F055-CODE-003）：各 CLI 家族定向凭据撤销与同源只读退出核验命令实现。
 * 拆分自 `cli-credential-cleaner.ts` 以保持模块职责清晰且远低于单文件行数上限。
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import type { CredentialVerifyResult } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord } from '@qiaozhi/orkest-core-storage'

import type { AuthStateProbeResult, CleanupCommandResult, CredentialCleanerDeps } from './cli-credential-cleaner.ts'
import { safeUnlinkManagedFile } from './cli-safe-fs.ts'

/** agy Linux 私有目录允许定向清理的三个令牌/认证缓存文件（保留 history/sessions 等全部其他文件）。 */
const AGY_TARGET_TOKEN_FILES = [
  'antigravity-cli/antigravity-oauth-token',
  'cache/acp-auth-state.json',
  'cache/onboarding.json',
] as const

const PROTECTED_HOME_DIRS = ['.codex', '.claude', '.gemini', '.config/opencode', '.zcode', '.dsh'] as const

export function isProtectedUserDefaultDir(dir: string): boolean {
  const home = homedir()
  const resolved = resolve(dir)
  return PROTECTED_HOME_DIRS.some(rel => resolved === resolve(join(home, rel)))
}

export async function resolveFamilyBinary(
  account: CliAccountRecord,
  fallback: string,
  resolver?: CredentialCleanerDeps['resolveBinaryPath'],
): Promise<string | undefined> {
  if (resolver === undefined) return fallback
  try {
    const resolved = await resolver(account)
    if (typeof resolved === 'string' && resolved.trim().length > 0) return resolved.trim()
  } catch { /* F055-CODE-003 R3：配置了路径解析器但失败时绝不静默回退裸命令名 */ }
  return undefined
}

function missingBinaryResult(familyId: string, bindingStamp: string, checkedAt: string): CredentialVerifyResult {
  return {
    outcome: 'manual_required',
    reason: `无法解析 ${familyId} 已确认的可执行文件路径，拒绝回退至 PATH 裸命令名，请人工确认并退出后复查`,
    manualSteps: `1) 确认主机上该 ${familyId} 账号对应的可执行文件路径；2) 人工执行登出并核对未登录状态后点击复查`,
    bindingStamp,
    checkedAt,
  }
}

type RunCmd = NonNullable<CredentialCleanerDeps['runCommand']>

export async function revokeAgyAccount(
  account: CliAccountRecord,
  deps: CredentialCleanerDeps,
  resolvedBin: string | undefined,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult> {
  const dir = account.binding_dir
  if (dir === undefined || dir.trim().length === 0 || !existsSync(dir)) {
    return {
      outcome: 'manual_required',
      reason: '无法确定 agy 账号对应的受管私有目录，禁止猜测或删除默认 ~/.gemini 目录',
      manualSteps: '1) 核对账号绑定的 `--gemini-dir` 私有目录；2) 确认未使用系统钥匙串后手动清除 OAuth 令牌并复查',
      bindingStamp,
      checkedAt,
    }
  }
  if (isProtectedUserDefaultDir(dir)) {
    return { outcome: 'manual_required', reason: '拒绝直接清理用户默认 ~/.gemini 目录，请人工退出或改用受管私有目录', bindingStamp, checkedAt }
  }
  for (const rel of AGY_TARGET_TOKEN_FILES) {
    const res = safeUnlinkManagedFile(dir, rel, deps.allowedManagedRoot)
    if (!res.ok) {
      return { outcome: 'target_changed', reason: res.reason, bindingStamp, checkedAt }
    }
  }
  if (deps.runCommand !== undefined) {
    const bin = deps.resolveBinaryPath === undefined ? (resolvedBin ?? 'agy') : resolvedBin
    if (bin === undefined) return missingBinaryResult('agy', bindingStamp, checkedAt)
    const verify = await deps.runCommand({ argv: [bin, 'acp', '--gemini-dir', dir, '--probe-auth'], timeoutMs: 5_000 })
    if (verify.timedOut) return { outcome: 'unknown', reason: 'agy 认证拒绝探测超时', bindingStamp, checkedAt }
    const combined = `${verify.stdout}\n${verify.stderr}`
    if (/keyringAuth/i.test(combined)) {
      return {
        outcome: 'manual_required',
        reason: '检测到 agy 仍可能命中系统钥匙串（keyringAuth），需人工清除钥匙串凭据',
        manualSteps: '1) 从系统钥匙串移除 Antigravity/Gemini 凭据；2) 返回点击「重试清除 / 复查」',
        bindingStamp,
        checkedAt,
      }
    }
    if (/-32000|Authentication required/i.test(combined)) {
      return { outcome: 'verified_signed_out', reason: '已定向清除受管私有目录令牌并收到 agy 明确认证拒绝（-32000）', bindingStamp, checkedAt }
    }
  }
  if (deps.verifyAuthState !== undefined) {
    const auth: AuthStateProbeResult = await deps.verifyAuthState(account.executor_id).catch(() => ({ state: 'unknown' as const }))
    if (auth.state === 'signed_out') {
      return { outcome: 'verified_signed_out', reason: '已定向清除受管私有目录令牌，且只读认证探针明确返回未登录（signed_out）', bindingStamp, checkedAt }
    }
    if (auth.state === 'signed_in') {
      return { outcome: 'signed_in', reason: auth.reason ?? '清理定向令牌后只读探针仍显示已登录（可能命中外部钥匙串）', bindingStamp, checkedAt }
    }
  }
  return { outcome: 'unknown', reason: '未能收到 agy 明确认证拒绝或只读未登录证据，保持未完成状态', bindingStamp, checkedAt }
}

export async function revokeCodexAccount(
  account: CliAccountRecord,
  run: RunCmd,
  bin: string,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult> {
  // F055-CODE-003：缺少受管绑定目录时严禁跑裸 `codex logout`，避免误影响默认 ~/.codex 或其他登录
  const dir = account.binding_dir
  if (dir === undefined || dir.trim().length === 0) {
    return {
      outcome: 'manual_required',
      reason: '缺少 Codex 受管账号绑定目录（CODEX_HOME），拒绝执行不限定目标的裸登出命令，请人工确认并退出后复查',
      manualSteps: '1) 确认该账号对应的 CODEX_HOME 目录；2) 使用目标路径执行 `codex logout` 并核对 `codex login status` 后点击复查',
      bindingStamp,
      checkedAt,
    }
  }
  if (isProtectedUserDefaultDir(dir)) {
    return { outcome: 'manual_required', reason: '目标指向本机默认 ~/.codex 共享目录，请确认共享影响后人工执行 `codex logout`', bindingStamp, checkedAt }
  }
  const scopedEnv: Record<string, string> = { CODEX_HOME: dir }
  const logout = await run({ argv: [bin, 'logout'], env: scopedEnv, timeoutMs: 6_000 })
  if (logout.timedOut) return { outcome: 'unknown', reason: 'codex logout 超时', bindingStamp, checkedAt }
  return parseCodexStatusResult(await run({ argv: [bin, 'login', 'status'], env: scopedEnv, timeoutMs: 6_000 }), bindingStamp, checkedAt)
}

function parseCodexStatusResult(status: CleanupCommandResult, bindingStamp: string, checkedAt: string): CredentialVerifyResult {
  if (status.timedOut) return { outcome: 'unknown', reason: 'codex 退出核验超时', bindingStamp, checkedAt }
  const out = `${status.stdout}\n${status.stderr}`
  if (/not logged in|signed_out|logged_out/i.test(out)) {
    return { outcome: 'verified_signed_out', reason: '已执行定向 codex 核验并收到明确未登录结果', bindingStamp, checkedAt }
  }
  if (/logged in/i.test(out)) return { outcome: 'signed_in', reason: '核验仍显示已登录，未确认退出', bindingStamp, checkedAt }
  return { outcome: 'unknown', reason: 'codex 退出核验输出不可判定，禁止按成功处理', bindingStamp, checkedAt }
}

export async function revokeClaudeAccount(
  account: CliAccountRecord,
  run: RunCmd,
  bin: string,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult> {
  const scopedEnv: Record<string, string> = account.binding_dir ? { CLAUDE_CONFIG_DIR: account.binding_dir } : {}
  const logout = await run({ argv: [bin, 'auth', 'logout'], env: scopedEnv, timeoutMs: 6_000 })
  if (logout.timedOut) return { outcome: 'unknown', reason: 'claude auth logout 超时', bindingStamp, checkedAt }
  return parseClaudeStatusResult(await run({ argv: [bin, 'auth', 'status'], env: scopedEnv, timeoutMs: 6_000 }), bindingStamp, checkedAt)
}

function parseClaudeStatusResult(status: CleanupCommandResult, bindingStamp: string, checkedAt: string): CredentialVerifyResult {
  if (status.timedOut) return { outcome: 'unknown', reason: 'claude auth status 核验超时', bindingStamp, checkedAt }
  try {
    const parsed = JSON.parse(status.stdout) as { loggedIn?: unknown }
    if (parsed.loggedIn === false) {
      return { outcome: 'verified_signed_out', reason: 'claude auth status 明确返回 loggedIn: false', bindingStamp, checkedAt }
    }
    if (parsed.loggedIn === true) {
      return { outcome: 'signed_in', reason: 'claude auth status 仍返回 loggedIn: true', bindingStamp, checkedAt }
    }
  } catch { /* 非法 JSON 落 unknown */ }
  return { outcome: 'unknown', reason: 'claude auth status 输出缺少明确的 loggedIn 布尔字段', bindingStamp, checkedAt }
}

export async function revokeOpenCodeAccount(
  account: CliAccountRecord,
  run: RunCmd,
  bin: string,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult> {
  const scopedEnv: Record<string, string> = account.binding_dir ? { XDG_CONFIG_HOME: account.binding_dir } : {}
  const logout = await run({ argv: [bin, 'auth', 'logout'], env: scopedEnv, timeoutMs: 6_000 })
  if (logout.timedOut) return { outcome: 'unknown', reason: 'opencode auth logout 超时', bindingStamp, checkedAt }
  return parseOpenCodeStatusResult(await run({ argv: [bin, 'auth', 'list'], env: scopedEnv, timeoutMs: 6_000 }), bindingStamp, checkedAt)
}

function parseOpenCodeStatusResult(list: CleanupCommandResult, bindingStamp: string, checkedAt: string): CredentialVerifyResult {
  if (list.timedOut) return { outcome: 'unknown', reason: 'opencode auth list 超时', bindingStamp, checkedAt }
  const out = `${list.stdout}\n${list.stderr}`
  if (/0 credentials|No authenticated integrations/i.test(out) && /external_sources:\s*none/i.test(out)) {
    return { outcome: 'verified_signed_out', reason: 'OpenCode 已确认零已认证集成且无外部凭据来源', bindingStamp, checkedAt }
  }
  return {
    outcome: 'manual_required',
    reason: 'OpenCode 只读列表为空不足以排除所有多集成或外部凭据源，请人工核对后复查',
    manualSteps: '1) 检查 OpenCode 配置中的所有 provider 凭据；2) 确认无外部凭据后返回点击复查',
    bindingStamp,
    checkedAt,
  }
}

export async function revokeZcodeAccount(
  run: RunCmd,
  bin: string,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult> {
  const logout = await run({ argv: [bin, 'logout'], timeoutMs: 6_000 })
  if (logout.timedOut) return { outcome: 'unknown', reason: 'zcode logout 超时', bindingStamp, checkedAt }
  return parseZcodeStatusResult(await run({ argv: [bin, 'auth', 'status'], timeoutMs: 6_000 }), bindingStamp, checkedAt)
}

function parseZcodeStatusResult(check: CleanupCommandResult, bindingStamp: string, checkedAt: string): CredentialVerifyResult {
  if (check.timedOut) return { outcome: 'unknown', reason: 'zcode 状态核验超时', bindingStamp, checkedAt }
  const out = `${check.stdout}\n${check.stderr}`
  if (/oauth_signed_out|not logged in/i.test(out) && !/external_provider_active/i.test(out)) {
    return { outcome: 'verified_signed_out', reason: 'zcode 共享 OAuth 已明确退出且无外部提供方凭据', bindingStamp, checkedAt }
  }
  return {
    outcome: 'manual_required',
    reason: '现有 zcode 契约未能给出肯定退出证据（或存在外部提供方凭据），需人工确认',
    manualSteps: '1) 执行 `zcode logout` 并核对外部 provider 密钥已移除；2) 完成后返回点击复查',
    bindingStamp,
    checkedAt,
  }
}

/**
 * F055-CODE-003：与退出命令绑定到同一次解析与校验的执行器路径和受管目录的只读退出复查。
 * 即使目标单账号已从执行器注册表注销，只要保留受管目录与已校验路径仍能完成独立只读复检。
 */
export async function verifySignedOutByDirectCommand(
  account: CliAccountRecord,
  deps: CredentialCleanerDeps,
  resolvedBin: string | undefined,
  bindingStamp: string,
  checkedAt: string,
): Promise<CredentialVerifyResult | undefined> {
  if (deps.runCommand === undefined) return undefined
  const fam = account.family_id
  const pickBin = (fallback: string): string | undefined => (deps.resolveBinaryPath === undefined ? (resolvedBin ?? fallback) : resolvedBin)
  if (fam === 'codex') {
    const dir = account.binding_dir
    if (dir === undefined || dir.trim().length === 0 || isProtectedUserDefaultDir(dir)) return undefined
    const bin = pickBin('codex')
    if (bin === undefined) return missingBinaryResult('codex', bindingStamp, checkedAt)
    return parseCodexStatusResult(await deps.runCommand({ argv: [bin, 'login', 'status'], env: { CODEX_HOME: dir }, timeoutMs: 6_000 }), bindingStamp, checkedAt)
  }
  if (fam === 'agy') {
    const dir = account.binding_dir
    if (dir === undefined || dir.trim().length === 0 || isProtectedUserDefaultDir(dir) || !existsSync(dir)) return undefined
    const bin = pickBin('agy')
    if (bin === undefined) return missingBinaryResult('agy', bindingStamp, checkedAt)
    const verify = await deps.runCommand({ argv: [bin, 'acp', '--gemini-dir', dir, '--probe-auth'], timeoutMs: 5_000 })
    if (verify.timedOut) return { outcome: 'unknown', reason: 'agy 认证复检超时', bindingStamp, checkedAt }
    const combined = `${verify.stdout}\n${verify.stderr}`
    if (/keyringAuth/i.test(combined)) return { outcome: 'manual_required', reason: 'agy 复检命中系统钥匙串（keyringAuth）', bindingStamp, checkedAt }
    if (/-32000|Authentication required/i.test(combined)) return { outcome: 'verified_signed_out', reason: 'agy 定向只读复检返回明确认证拒绝（-32000）', bindingStamp, checkedAt }
    return { outcome: 'unknown', reason: 'agy 定向只读复检状态不可判定', bindingStamp, checkedAt }
  }
  if (fam === 'claude-code' && deps.realClaudePaused === false) {
    const bin = pickBin('claude')
    if (bin === undefined) return missingBinaryResult('claude-code', bindingStamp, checkedAt)
    const scopedEnv: Record<string, string> = account.binding_dir ? { CLAUDE_CONFIG_DIR: account.binding_dir } : {}
    return parseClaudeStatusResult(await deps.runCommand({ argv: [bin, 'auth', 'status'], env: scopedEnv, timeoutMs: 6_000 }), bindingStamp, checkedAt)
  }
  if (fam === 'opencode') {
    const bin = pickBin('opencode')
    if (bin === undefined) return missingBinaryResult('opencode', bindingStamp, checkedAt)
    const scopedEnv: Record<string, string> = account.binding_dir ? { XDG_CONFIG_HOME: account.binding_dir } : {}
    return parseOpenCodeStatusResult(await deps.runCommand({ argv: [bin, 'auth', 'list'], env: scopedEnv, timeoutMs: 6_000 }), bindingStamp, checkedAt)
  }
  if (fam === 'zcode') {
    const bin = pickBin('zcode')
    if (bin === undefined) return missingBinaryResult('zcode', bindingStamp, checkedAt)
    return parseZcodeStatusResult(await deps.runCommand({ argv: [bin, 'auth', 'status'], timeoutMs: 6_000 }), bindingStamp, checkedAt)
  }
  return undefined
}
