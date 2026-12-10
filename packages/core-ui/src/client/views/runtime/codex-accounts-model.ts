/** F054 UX-001: runtime rows and revision-safe settings edits use stable account ids. */
import { CODEX_DEFAULT_ACCOUNT_ID, codexAccountOfExecutor, codexAccountsOf, codexExecutorIdOf, isPrivateCodexExecutor } from '@qiaozhi/orkest-contracts'
import type { AuthState } from '@qiaozhi/orkest-contracts'

export interface CodexAccountsConfig { readonly accounts?: readonly string[] }
export type CodexAccountEdit = { readonly kind: 'add' | 'remove'; readonly accountId: string }

export function codexAccountRowsOf(config: CodexAccountsConfig | undefined, current: readonly { executorId: string; online: boolean; auth?: AuthState; reason?: string }[]) {
  const registered = current.filter(row => isPrivateCodexExecutor(row.executorId)).map(row => codexAccountOfExecutor(row.executorId)!)
  const checked = codexAccountsOf(config?.accounts).accounts
  const ids = config === undefined && current.length > 0 ? registered : checked
  return [CODEX_DEFAULT_ACCOUNT_ID, ...ids].map(accountId => {
    const executorId = codexExecutorIdOf(accountId)
    const status = current.find(row => row.executorId === executorId)
    return {
      accountId, executorId, isDefault: accountId === CODEX_DEFAULT_ACCOUNT_ID,
      state: status?.auth?.state ?? (status?.online === false ? 'unavailable' : 'unknown'),
      ...(status?.reason === undefined ? {} : { reason: status.reason }),
    }
  })
}

export function codexAccountEditOf(config: CodexAccountsConfig | undefined, edit: CodexAccountEdit): { readonly ok: true; readonly accounts: readonly string[] } | { readonly ok: false; readonly reason: string } {
  if (edit.accountId === CODEX_DEFAULT_ACCOUNT_ID) return { ok: false, reason: '默认 Codex 账号由宿主管理' }
  const previous = codexAccountsOf(config?.accounts).accounts
  if (edit.kind === 'remove') return { ok: true, accounts: previous.filter(id => id !== edit.accountId) }
  const checked = codexAccountsOf([...previous, edit.accountId])
  if (checked.problems.length !== 0) return { ok: false, reason: checked.problems[0]! }
  return { ok: true, accounts: checked.accounts }
}
