/** F054 FR-001 / DR-001: stable account ids, executor ids and private home paths. */
import type { CodexAccountReadiness } from './runtime-info.ts'

export const CODEX_FAMILY_ID = 'codex'
export const CODEX_DEFAULT_ACCOUNT_ID = 'gpt-plus'

const PRE_REGISTERED_ACCOUNT_ID = 'gpt-5x'
const ACCOUNTS_SUBDIR = 'orkest/codex-accounts'
const ACCOUNT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/u

function accountIdProblem(id: string): string | undefined {
  if (id === CODEX_DEFAULT_ACCOUNT_ID) return `账号 ID ${id} 保留给默认账号`
  if (!ACCOUNT_ID_PATTERN.test(id)) return '账号 ID 格式为 1–24 个小写字母、数字或连字符，首尾须为字母或数字'
  return undefined
}

function checked(id: string): string {
  const problem = accountIdProblem(id)
  if (problem !== undefined) throw new Error(problem)
  return id
}

export function codexExecutorIdOf(accountId = CODEX_DEFAULT_ACCOUNT_ID): string {
  return accountId === CODEX_DEFAULT_ACCOUNT_ID ? CODEX_FAMILY_ID : `${CODEX_FAMILY_ID}-${checked(accountId)}`
}

export function codexAccountOfExecutor(executorId: string): string | undefined {
  if (executorId === CODEX_FAMILY_ID) return CODEX_DEFAULT_ACCOUNT_ID
  const prefix = `${CODEX_FAMILY_ID}-`
  if (!executorId.startsWith(prefix)) return undefined
  const id = executorId.slice(prefix.length)
  return accountIdProblem(id) === undefined ? id : undefined
}

export function isPrivateCodexExecutor(executorId: string): boolean {
  const account = codexAccountOfExecutor(executorId)
  return account !== undefined && account !== CODEX_DEFAULT_ACCOUNT_ID
}

/** Catalog caches cannot extend the lifetime of authentication evidence. */
export function codexAccountReason(executorId: string, evidence: CodexAccountReadiness | undefined, now: number): string | undefined {
  if (!isPrivateCodexExecutor(executorId)) return undefined
  if (evidence?.state !== 'ready') return evidence?.reason ?? 'Codex 账号尚未验证 ChatGPT 登录'
  if (!Number.isFinite(evidence.observedAt) || now - evidence.observedAt >= 30_000) return 'Codex 账号登录状态已过期，请重新检查'
  return undefined
}

/** Only additional accounts have a profile-managed home. The host verifies the actual path before use. */
export function codexPrivateHomeOf(profileDir: string, accountId: string): string {
  return `${profileDir.replace(/\/+$/u, '')}/${ACCOUNTS_SUBDIR}/${checked(accountId)}`
}

/** An omitted configuration pre-registers one account. An explicit array replaces that default. */
export function codexAccountsOf(raw: unknown): { accounts: readonly string[]; problems: readonly string[] } {
  if (raw === undefined) return { accounts: [PRE_REGISTERED_ACCOUNT_ID], problems: [] }
  if (!Array.isArray(raw)) return { accounts: [], problems: ['Codex 额外账号配置须为账号 ID 列表'] }
  const accounts = new Set<string>()
  const problems: string[] = []
  for (const [index, item] of raw.entries()) {
    if (typeof item !== 'string') {
      problems.push(`第 ${index + 1} 个 Codex 账号 ID 须为字符串`)
      continue
    }
    const problem = accountIdProblem(item)
    if (problem !== undefined) {
      problems.push(`第 ${index + 1} 个 Codex 账号未登记：${problem}`)
      continue
    }
    if (accounts.has(item)) {
      problems.push(`Codex 账号 ID ${item} 重复，保留第一个配置项`)
      continue
    }
    accounts.add(item)
  }
  return { accounts: [...accounts], problems }
}
