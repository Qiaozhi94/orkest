import { executorNameOf } from './combo-picker-model.ts'
import type { PickerExecutor, PickerLeaf, PickerMember, PickerModel, PickerTree } from './combo-picker-model.ts'

interface Account {
  readonly id: string
  readonly name: string
  readonly cli: string
  readonly status?: '已登录' | '已连接'
}

type ModelRow = { readonly id: string; readonly name: string; readonly detail: string; readonly account: Account; readonly model: PickerModel }
type MemberRow = { readonly id: string; readonly name: string; readonly detail: string; readonly member: PickerMember }
export type PanelRow = ModelRow | MemberRow

const DEPTH_NAMES: Readonly<Record<string, string>> = { low: '低', medium: '中', high: '高', xhigh: '极高' }
export const depthName = (depth: string): string => DEPTH_NAMES[depth] ?? depth

export function pickerDepth(leaf: PickerLeaf): string {
  if (leaf.effort !== undefined) return depthName(leaf.effort)
  const reported = /^默认（= (.+)）$/u.exec(leaf.label)?.[1]
  return reported === undefined ? '跟随 CLI' : '跟随 CLI（' + depthName(reported) + '）'
}

function accountOf(id: string, executors: readonly PickerExecutor[]): Account {
  const executor = executors.find(value => value.executorId === id)
  const label = executorNameOf(id, executors)
  const name = id === 'agy' ? 'Gemini' : id === 'dsh-native' ? 'DeepSeek Harness' : label
  const cli = id === 'codex' || id.startsWith('codex-') ? 'Codex' : id === 'agy' || id.startsWith('agy-') ? 'agy' : id === 'dsh-native' ? 'dsh' : label
  const status = executor?.auth?.state === 'signed_in' ? '已登录' : (executor?.online === true || executor?.state === 'online') ? '已连接' : undefined
  return { id, name, cli, ...(status === undefined ? {} : { status }) }
}

const modelLabel = (model: PickerModel): string => model.label.replace(/（CLI 默认）$/u, '')
function shortName(model: PickerModel): string {
  const label = modelLabel(model)
  const provider = model.providerLabel ?? (model.model.includes('/') ? model.model.split('/')[0] : undefined)
  const prefix = provider === undefined ? '' : provider + ' · '
  return label.startsWith(prefix) ? label.slice(prefix.length) : label
}

export function pickerModelName(model: PickerModel, siblings: readonly PickerModel[] = []): string {
  const name = shortName(model)
  const collisions = siblings.filter(other => other.key !== model.key && shortName(other) === name)
  if (collisions.length === 0) return name
  const label = modelLabel(model)
  return collisions.some(other => modelLabel(other) === label) ? model.model : label
}

export function pickerModelDetail(id: string, executors: readonly PickerExecutor[]): string {
  const { cli, name } = accountOf(id, executors)
  return cli === name ? name : [cli, name].join(' · ')
}

const ACCOUNT_ORDER: Readonly<Record<string, number>> = { Codex: 0, agy: 1, dsh: 2 }
const rankOf = (account: Account): number => ACCOUNT_ORDER[account.cli] ?? 3

export function pickerOptions(tree: PickerTree, executors: readonly PickerExecutor[], leadId: string | undefined) {
  const hiddenAccounts = new Set(executors.filter(entry =>
    (entry.online === false && entry.stateUnknown !== true) || entry.state === 'offline' || entry.auth?.state === 'signed_out',
  ).map(entry => entry.executorId))
  const groups = tree.groups.filter(group => group.models.length > 0 && !hiddenAccounts.has(group.executorId))
    .map(group => ({ group, account: accountOf(group.executorId, executors) }))
    .sort((a, b) => rankOf(a.account) - rankOf(b.account))
  const models: ModelRow[] = groups.flatMap(({ group, account }) => group.models.map(model => ({
    id: model.key, name: pickerModelName(model, group.models), detail: pickerModelDetail(account.id, executors), account, model,
  })))
  const members: MemberRow[] = tree.members
    .filter(member => member.executorId === undefined || !hiddenAccounts.has(member.executorId))
    .map(member => ({
      id: member.id, name: member.id === leadId ? '主理人' : member.label,
      detail: member.executorId === undefined ? member.label : [accountOf(member.executorId, executors).name, member.label].join(' · '), member,
    }))
  return { accounts: groups.map(({ account }) => account), rows: [...members, ...models] }
}

export function pickerResults(rows: readonly PanelRow[], query: string, accountId: string, recent: readonly string[]) {
  const text = query.trim().toLocaleLowerCase()
  const filtered = rows.filter(row => {
    const account = 'account' in row ? row.account.id : 'members'
    const label = [row.name, row.detail, 'member' in row ? '续聊' : row.model.model].join(' ').toLocaleLowerCase()
    return (accountId === '' || accountId === account) && label.includes(text)
  })
  const quick = text === '' && accountId === '' ? filtered.filter(row => 'member' in row || recent.includes(row.id)) : []
  return { count: filtered.length, quick, rest: filtered.filter(row => !quick.includes(row)) }
}
