/**
 * F055（FR-004 / §7 凭据撤销矩阵 / DQ-003；F055-CODE-003）：
 * 各 CLI 家族凭据撤销与肯定退出核验适配器。
 *
 * 安全红线：
 * 1. 严禁猜测或递归删除凭据/配置/会话目录；严禁复制凭据内容；Core 只保存非敏感绑定戳。
 * 2. 外部环境变量只检查是否存在并向用户展示变量名，绝不读取或回传环境变量值。
 * 3. `dsh-native` 宿主凭据永不纳入清除；真实 Claude CLI 遵循仓库 SOP 暂停规则（无替身探针时转手动续办）。
 * 4. 缺二进制、超时、未知输出、空目录、缺受管绑定目录或仍有外部凭据一律不得记为 `verified_signed_out`。
 */

import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'

import type { CredentialVerifyResult } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord } from '@qiaozhi/orkest-core-storage'

import {
  revokeAgyAccount,
  revokeClaudeAccount,
  revokeCodexAccount,
  revokeOpenCodeAccount,
  revokeZcodeAccount,
  verifySignedOutByDirectCommand,
} from './cli-credential-commands.ts'
import type { CredentialCleanerPort } from './cli-remove-flow.ts'

export interface CleanupCommandResult {
  readonly exitCode: number | null
  readonly timedOut?: boolean
  readonly stdout: string
  readonly stderr: string
}

export interface AuthStateProbeResult {
  readonly state: 'signed_in' | 'signed_out' | 'unknown'
  readonly reason?: string
}

export interface CredentialCleanerDeps {
  readonly now: () => string
  /** 可选命令执行器（生产经 `ctx.subprocess`，测试可注入替身；严禁 child_process）。 */
  readonly runCommand?: (spec: { readonly argv: readonly string[]; readonly env?: Readonly<Record<string, string>>; readonly timeoutMs: number }) => Promise<CleanupCommandResult>
  /** F055-CODE-003：解析目标执行器/家族实际生效的可执行文件路径（手选路径优先）。 */
  readonly resolveBinaryPath?: (account: CliAccountRecord) => Promise<string | undefined> | string | undefined
  /** F055-CODE-003：只读认证态探针（生产接 `runtimes.local({ force: true, executorIds })`）。 */
  readonly verifyAuthState?: (executorId: string) => Promise<AuthStateProbeResult>
  /** F055-CODE-003：受管私有目录允许根目录（用于 agy 定向清理越界防护）。 */
  readonly allowedManagedRoot?: string
  /** 读取环境变量（仅查是否存在，不读值回传）。 */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** 可选自定义撤销核验钩子（用于隔离测试替身或特定执行器扩展）。 */
  readonly customRevoker?: (account: CliAccountRecord, ctx: { readonly familyId: string; readonly opId: string; readonly generation: number; readonly bindingStamp: string }) => Promise<CredentialVerifyResult | undefined>
  /** 真实 Claude CLI 是否处于 SOP 暂停状态（默认 true）。 */
  readonly realClaudePaused?: boolean
}

const FAMILY_EXTERNAL_ENVS: Readonly<Record<string, readonly string[]>> = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  'claude-code': ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  agy: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  opencode: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENCODE_API_KEY', 'DEEPSEEK_API_KEY'],
  zcode: ['ZAI_API_KEY', 'ZCODE_API_KEY'],
}

function presentEnvNames(familyId: string, env: Readonly<Record<string, string | undefined>>): readonly string[] {
  const keys = FAMILY_EXTERNAL_ENVS[familyId] ?? []
  return keys.filter(k => typeof env[k] === 'string' && env[k]!.trim().length > 0)
}

/** F055-CODE-003 R4：单次解析执行器路径并同时计算绑定戳，确保校验与执行严格共用同一次解析结果。 */
async function resolveBinaryAndStamp(
  account: CliAccountRecord,
  env: Readonly<Record<string, string | undefined>>,
  resolver?: CredentialCleanerDeps['resolveBinaryPath'],
): Promise<{ readonly bin?: string; readonly stamp: string }> {
  let resolvedBin: string | undefined
  let binIdentity = ''
  if (resolver !== undefined) {
    let rawPath: string | undefined
    try {
      rawPath = await resolver(account)
    } catch {
      rawPath = undefined
    }
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      binIdentity = 'bin:unresolved'
    } else {
      const trimmed = rawPath.trim()
      resolvedBin = trimmed
      if (existsSync(trimmed)) {
        try {
          const real = realpathSync(trimmed)
          const st = statSync(real)
          binIdentity = `bin:${real}:${st.dev}:${st.ino}:${st.size}:${Math.trunc(st.mtimeMs)}`
        } catch {
          binIdentity = `bin:${trimmed}`
        }
      } else {
        binIdentity = `bin:${trimmed}`
      }
    }
  }
  let canonicalDir = account.binding_dir ?? ''
  if (canonicalDir.length > 0 && existsSync(canonicalDir)) {
    try { canonicalDir = realpathSync(canonicalDir) } catch { /* 保留原路径 */ }
  }
  const extNames = presentEnvNames(account.family_id, env).join(',')
  const raw = [account.family_id, account.account_id, account.executor_id, account.binding_dir ?? '', canonicalDir, binIdentity, account.deployment ?? 'cloud', extNames].join('|')
  const stamp = `bstamp_${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`
  return resolvedBin === undefined ? { stamp } : { bin: resolvedBin, stamp }
}

export function createCliCredentialCleaner(deps: CredentialCleanerDeps): CredentialCleanerPort {
  const env = deps.env ?? process.env
  const realClaudePaused = deps.realClaudePaused ?? true

  const readBindingStamp = async (account: CliAccountRecord): Promise<string> => (await resolveBinaryAndStamp(account, env, deps.resolveBinaryPath)).stamp

  const verifySignedOutOnly: NonNullable<CredentialCleanerPort['verifySignedOutOnly']> = async (account, ctx) => {
    const checkedAt = deps.now()
    const resolved = await resolveBinaryAndStamp(account, env, deps.resolveBinaryPath)
    if (ctx.expectedStamp !== undefined && resolved.stamp !== ctx.expectedStamp) {
      return { outcome: 'target_changed', reason: '目标账号绑定身份已变化，已停止清除', bindingStamp: resolved.stamp, checkedAt }
    }
    const externalVars = presentEnvNames(ctx.familyId, env)
    if (externalVars.length > 0) {
      return { outcome: 'manual_required', reason: `仍存在外部凭据环境变量：${externalVars.join('、')}`, bindingStamp: resolved.stamp, checkedAt }
    }
    // F055-CODE-003：与退出命令共用同一次已校验的执行器路径和受管目录执行定向只读复查
    const direct = await verifySignedOutByDirectCommand(account, deps, resolved.bin, resolved.stamp, checkedAt)
    if (direct !== undefined) return direct

    if (deps.verifyAuthState === undefined) {
      return { outcome: 'unknown', reason: '缺少只读认证复查探针', bindingStamp: resolved.stamp, checkedAt }
    }
    const auth: AuthStateProbeResult = await deps.verifyAuthState(account.executor_id).catch(() => ({ state: 'unknown' as const }))
    if (auth.state === 'signed_out') return { outcome: 'verified_signed_out', reason: '只读认证复查明确返回未登录（signed_out）', bindingStamp: resolved.stamp, checkedAt }
    if (auth.state === 'signed_in') return { outcome: 'signed_in', reason: auth.reason ?? '只读认证复查显示账号仍处于已登录状态', bindingStamp: resolved.stamp, checkedAt }
    return { outcome: 'unknown', reason: auth.reason ?? '只读认证复查状态未知', bindingStamp: resolved.stamp, checkedAt }
  }

  const revokeAndVerify: CredentialCleanerPort['revokeAndVerify'] = async (account, ctx) => {
    const checkedAt = deps.now()
    if (ctx.familyId === 'dsh-native') {
      return { outcome: 'failed', reason: 'DeepSeek Harness 宿主凭据不纳入移除流程', checkedAt }
    }

    const initial = await resolveBinaryAndStamp(account, env, deps.resolveBinaryPath)
    const expectedStamp = ctx.expectedStamp ?? initial.stamp
    if (ctx.expectedStamp !== undefined && initial.stamp !== ctx.expectedStamp) {
      return { outcome: 'target_changed', reason: '目标账号绑定身份或外部凭据来源已变化，已停止清除，请重新预览确认', bindingStamp: initial.stamp, checkedAt }
    }

    const externalVars = presentEnvNames(ctx.familyId, env)
    if (externalVars.length > 0) {
      return {
        outcome: 'manual_required',
        reason: `检测到外部凭据环境变量（仅列名称）：${externalVars.join('、')}；Orkest 不会读取或改写宿主环境变量，无法确认已完全退出`,
        manualSteps: `1) 在启动环境中取消导出或移除：${externalVars.join('、')}；2) 重启对应的执行主机或终端会话后，返回此处点击「重试清除 / 复查」`,
        bindingStamp: initial.stamp,
        checkedAt,
      }
    }

    if (deps.customRevoker !== undefined) {
      const custom = await deps.customRevoker(account, { familyId: ctx.familyId, opId: ctx.opId, generation: ctx.generation, bindingStamp: initial.stamp })
      if (custom !== undefined) return { ...custom, bindingStamp: custom.bindingStamp ?? initial.stamp }
    }

    if (ctx.familyId === 'claude-code' && realClaudePaused) {
      return {
        outcome: 'manual_required',
        reason: '真实 Claude CLI 操作当前按仓库 SOP 暂停，请人工完成登出并核对 `claude auth status` 输出 `loggedIn: false`',
        manualSteps: '1) 在目标主机执行 `claude auth logout`；2) 执行 `claude auth status` 确认 `loggedIn: false` 后点击复查',
        bindingStamp: initial.stamp,
        checkedAt,
      }
    }

    if (ctx.familyId === 'agy') {
      return revokeAgyAccount(account, deps, initial.bin, initial.stamp, checkedAt)
    }

    let active = initial
    if (deps.verifyAuthState !== undefined) {
      const pre = await deps.verifyAuthState(account.executor_id).catch(() => ({ state: 'unknown' as const }))
      // F055-CODE-003 R4：只读认证探测返回后立即单次重算绑定与执行文件身份，探测期间路径切换绝不可继续登出！
      active = await resolveBinaryAndStamp(account, env, deps.resolveBinaryPath)
      if (active.stamp !== expectedStamp) {
        return {
          outcome: 'target_changed',
          reason: '认证探测期间目标执行文件或绑定身份已变化，已停止登出，请重新预览确认',
          bindingStamp: active.stamp,
          checkedAt: deps.now(),
        }
      }
      if (pre.state === 'signed_out') {
        return { outcome: 'verified_signed_out', reason: `只读认证探针已确认 ${account.profile_name} 处于未登录态`, bindingStamp: active.stamp, checkedAt }
      }
    }

    if (deps.runCommand === undefined) {
      return {
        outcome: 'manual_required',
        reason: `当前执行器（${ctx.familyId}）未接通自动登出探针，请人工登出后点击复查`,
        manualSteps: `1) 在目标执行主机对账号 ${account.profile_name}（${account.account_id}）执行官方退出登录命令；2) 确认已无可用登录态后返回点击「重试清除 / 复查」`,
        bindingStamp: active.stamp,
        checkedAt,
      }
    }

    const pickBin = (fallback: string): string | undefined => (deps.resolveBinaryPath === undefined ? (active.bin ?? fallback) : active.bin)
    const missingBin = (): CredentialVerifyResult => ({
      outcome: 'manual_required',
      reason: `无法解析 ${ctx.familyId} 已确认的可执行文件路径，拒绝回退至 PATH 裸命令名，请人工确认并退出后复查`,
      manualSteps: `1) 确认主机上该 ${ctx.familyId} 账号对应的可执行文件路径；2) 人工执行登出并核对未登录状态后点击复查`,
      bindingStamp: active.stamp,
      checkedAt,
    })

    if (ctx.familyId === 'codex') {
      const bin = pickBin('codex')
      if (bin === undefined) return missingBin()
      return revokeCodexAccount(account, deps.runCommand, bin, active.stamp, checkedAt)
    }
    if (ctx.familyId === 'claude-code') {
      const bin = pickBin('claude')
      if (bin === undefined) return missingBin()
      return revokeClaudeAccount(account, deps.runCommand, bin, active.stamp, checkedAt)
    }
    if (ctx.familyId === 'opencode') {
      const bin = pickBin('opencode')
      if (bin === undefined) return missingBin()
      return revokeOpenCodeAccount(account, deps.runCommand, bin, active.stamp, checkedAt)
    }
    if (ctx.familyId === 'zcode') {
      const bin = pickBin('zcode')
      if (bin === undefined) return missingBin()
      return revokeZcodeAccount(deps.runCommand, bin, active.stamp, checkedAt)
    }

    return {
      outcome: 'manual_required',
      reason: `尚未为 ${ctx.familyId} 配置肯定退出核验规则，请按官方文档退出后复查`,
      bindingStamp: active.stamp,
      checkedAt,
    }
  }

  return { readBindingStamp, revokeAndVerify, verifySignedOutOnly }
}
