/**
 * F050（spec FR-001 / FR-004 / FR-005、UX-001 / UX-002；design §6）——运行时页 agy tab 的「账号」小节：纯模型。
 *
 * - 账号行：取运行时视图里 agy 家族的执行器（缺省 `agy` 在前），显示名、私有目录都来自插件报的值（描述符显示名、生效配置「私有目录」），
 *   不读探测里的身份（NFR-002）。
 * - 写入：缺省账号改名写 `label`（清空删键、显示回落「agy」）；额外账号增删改名整体替换 `accounts`。写成功后等运行时推送，不本地乐观改表；
 *   写失败回读现值并带原因返回。设置服务不在时只读。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/agy-accounts-model
 */
import { AGY_FAMILY_ID, agyAccountIdProblem, agyAccountOfExecutor, agyGeminiDirOf } from '@qiaozhi/orkest-contracts'
import type { RuntimeExecutorView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { StatusLine } from './runtime-basics.ts'

/** agy 插件的设置命名空间（= 插件行 id）。 */
export const AGY_SETTINGS_NS = 'orkest-executor-agy'

export interface AgyAccount {
  readonly id: string
  readonly label: string
}

/** agy 插件配置里与账号有关的两项（`label` 是缺省账号的显示名）。 */
export interface AgyAccountsConfig {
  readonly label?: string
  readonly accounts?: readonly AgyAccount[]
}

export type AgyAccountEdit =
  | { readonly kind: 'add'; readonly account: AgyAccount }
  | { readonly kind: 'rename'; readonly id?: string; readonly label: string }
  | { readonly kind: 'remove'; readonly id: string }

export interface AgyAccountWriteInput {
  readonly config: AgyAccountsConfig
  readonly edit: AgyAccountEdit
  readonly servicesAvailable: boolean
  /** 注入的写入（生产为 `writeSettingsField`，path 是 `['label']` 或 `['accounts']`）；`value: undefined` = 删键。 */
  readonly write: (input: { readonly path: string[]; readonly value: unknown }) => Promise<unknown>
  /** 写失败后回读现值。 */
  readonly reread?: () => Promise<AgyAccountsConfig>
}

export interface AgyAccountWriteResult {
  readonly ok: boolean
  readonly reason?: string
  /** 写失败时回读到的现值。 */
  readonly config?: AgyAccountsConfig
}

export const AGY_ACCOUNTS_COPY = {
  servicesUnavailable: '设置服务不可用：账号列表只读（在 dsh 设置里确认 agy 插件在运行）',
  duplicate: (id: string) => `账号 id「${id}」重复：每个账号的 id 须唯一`,
  writeFailed: (message: string) => `没有保存：${message}（已重读现值）`,
} as const

/**
 * 校验并写一次账号编辑（输入的 `config` 不改，等运行时推送）。
 * @param input - 现值、编辑、服务可用性与注入的写入。
 */
export async function writeAgyAccount(input: AgyAccountWriteInput): Promise<AgyAccountWriteResult> {
  if (!input.servicesAvailable) return { ok: false, reason: AGY_ACCOUNTS_COPY.servicesUnavailable }
  const accounts = input.config.accounts ?? []
  let write: { readonly path: string[]; readonly value: unknown }
  const edit = input.edit
  if (edit.kind === 'add') {
    const problem = agyAccountIdProblem(edit.account.id)
    if (problem !== undefined) return { ok: false, reason: problem }
    if (accounts.some(a => a.id === edit.account.id)) return { ok: false, reason: AGY_ACCOUNTS_COPY.duplicate(edit.account.id) }
    write = { path: ['accounts'], value: [...accounts, { id: edit.account.id, label: edit.account.label.trim() }] }
  } else if (edit.kind === 'rename') {
    const label = edit.label.trim()
    write = edit.id === undefined
      ? { path: ['label'], value: label === '' ? undefined : label }
      : { path: ['accounts'], value: accounts.map(a => a.id === edit.id ? { ...a, label } : a) }
  } else {
    write = { path: ['accounts'], value: accounts.filter(a => a.id !== edit.id) }
  }
  try {
    await input.write(write)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const fresh = input.reread === undefined ? undefined : await input.reread().catch(() => undefined)
    return { ok: false, reason: AGY_ACCOUNTS_COPY.writeFailed(message), ...(fresh === undefined ? {} : { config: fresh }) }
  }
}

/**
 * F050-CODE-001：同一页面的账号编辑排成一列——每笔轮到写入时才按 `getConfig()` 的最新配置现算数组（前一笔落盘后的值），
 * 不用渲染时的旧数组：否则删除挂起时提交的改名会在冲突重试里把已删的账号写回、或丢掉另一笔改动。
 * @param deps.getConfig - 现读最新配置（生产为设置表单快照）。
 * @param deps.servicesAvailable - 现读设置服务是否可写。
 * @param deps.write - 注入的写入（生产为 `writeSettingsField`，修订号也在写入时现读）。
 */
export function createAgyAccountWriter(deps: { readonly getConfig: () => AgyAccountsConfig; readonly servicesAvailable: () => boolean; readonly write: AgyAccountWriteInput['write'] }): { apply(edit: AgyAccountEdit): Promise<AgyAccountWriteResult> } {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    apply(edit) {
      const run = tail.then(() => writeAgyAccount({ config: deps.getConfig(), edit, servicesAvailable: deps.servicesAvailable(), write: deps.write }))
      tail = run.catch(() => undefined)
      return run
    },
  }
}

export interface AgyAccountRow {
  readonly executorId: string
  /** 账号 id（缺省账号为空字符串）。 */
  readonly accountId: string
  readonly label: string
  readonly online: boolean
  readonly reason?: string
  /** 缺省账号不可删。 */
  readonly removable: boolean
  /** 账号 id 保存后不可改。 */
  readonly idEditable: boolean
  readonly geminiDir: string
  /** 离线且读到登录态（或未登录）时给的登录命令（私有目录取插件报的生效值）；在线不给。 */
  readonly loginCommand?: string
  readonly subscriptionTier?: unknown
  readonly comboCount: number
}

const SHELL_PLAIN = /^[\w@%+=:,./-]+$/u
const shellQuote = (s: string): string => SHELL_PLAIN.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`

const privateDirOf = (e: RuntimeExecutorView): string => e.effectiveConfig?.find(i => i.label === '私有目录')?.value ?? ''

/** 离线、读到了登录态（或探测判未登录）才给登录：缺二进制、私有目录不可用等不是登录能解决的。 */
const needsLogin = (e: RuntimeExecutorView): boolean => !e.online && e.stateUnknown !== true && (e.auth !== undefined || (e.reason ?? '').startsWith('not_signed_in'))

/**
 * agy tab 的账号行：缺省账号在前，其余按视图顺序。
 * @param view - 运行时视图。
 */
export function agyAccountRowsOf(view: Pick<RuntimeView, 'executors'>): readonly AgyAccountRow[] {
  const members = view.executors.filter(e => agyAccountOfExecutor(e.executorId) !== undefined)
  const ordered = [...members.filter(e => e.executorId === AGY_FAMILY_ID), ...members.filter(e => e.executorId !== AGY_FAMILY_ID)]
  return ordered.map((e): AgyAccountRow => {
    const accountId = agyAccountOfExecutor(e.executorId) ?? ''
    const geminiDir = privateDirOf(e)
    const loginCommand = needsLogin(e) && geminiDir !== '' && !/[\r\n]/u.test(geminiDir)
      ? `${e.cliPath === undefined || /[\r\n]/u.test(e.cliPath) ? 'agy' : shellQuote(e.cliPath)} acp --login --disable-telemetry --gemini-dir ${shellQuote(geminiDir)}`
      : undefined
    const tier = (e as { readonly subscriptionTier?: unknown }).subscriptionTier
    return {
      executorId: e.executorId, accountId, label: e.displayName, online: e.online,
      ...(e.online || e.reason === undefined ? {} : { reason: e.reason }),
      removable: accountId !== '', idEditable: false, geminiDir,
      ...(loginCommand === undefined ? {} : { loginCommand }),
      ...(e.online && tier !== undefined ? { subscriptionTier: tier } : {}),
      comboCount: e.combos.length,
    }
  })
}

/**
 * 删除确认文案（design §6）：本账号有在飞执行时写明运行数与「立即中断」，否则省去这一句。
 * @param input.label - 账号显示名。
 * @param input.executorId - 账号的执行器 id。
 * @param input.view - 运行时视图（数该执行器的在飞执行）。
 */
export function agyDeleteConfirmation(input: { readonly label: string; readonly executorId: string; readonly view: Pick<RuntimeView, 'executors'> }): string {
  const running = input.view.executors.find(e => e.executorId === input.executorId)?.inflight.length ?? 0
  const head = running > 0 ? `${input.label} 有 ${String(running)} 个执行正在运行，删除会立即中断（结算为失败）。` : ''
  return `${head}删除后该账号的成员将不可派工，私有目录与登录态保留，同 id 加回即可恢复。`
}

/**
 * F050 UX-002：一族多账号的汇总状态——全部在线写「在线」，否则「N 个账号 · a 在线 · b 未登录 · …」（只列非零项）。
 * @param members - 同一 tab 的执行器（≥ 2 个）。
 */
export function accountsStatusOf(members: readonly Pick<RuntimeExecutorView, 'online' | 'stateUnknown' | 'reason' | 'auth'>[]): StatusLine {
  const online = members.filter(x => x.online).length
  if (online === members.length) return { kind: 'online', text: '在线' }
  const signedOut = members.filter(x => !x.online && x.stateUnknown !== true && (x.auth?.state === 'signed_out' || (x.reason ?? '').startsWith('not_signed_in'))).length
  const unknown = members.filter(x => !x.online && x.stateUnknown === true).length
  const offline = members.length - online - signedOut - unknown
  const parts = [[online, '在线'], [signedOut, '未登录'], [offline, '离线'], [unknown, '状态未知']].filter(([n]) => (n as number) > 0).map(([n, what]) => `${String(n)} ${String(what)}`)
  return { kind: online > 0 ? 'online' : 'offline', text: `${String(members.length)} 个账号 · ${parts.join(' · ')}` }
}

/**
 * F047 FR-007：`<agy> acp --login --disable-telemetry --gemini-dir <私有 .gemini>`——文档化的登录参数，与成员拉起同一私有目录
 * （打印 Google 授权网址、等授权码，登录完即退出）。私有目录由 Core 的 `profileDir` 按 contracts 的同一规则推导；读不到 `profileDir`
 * （或含回车换行）时不给命令（不猜私有目录在哪，不退回用户自己的 ~/.gemini）。
 */
export function agyLoginCommandOf(cliPath: string | undefined, profileDir: string | undefined, accountId?: string): string | undefined {
  if (profileDir === undefined || profileDir.trim() === '' || /[\r\n]/.test(profileDir)) return undefined
  return `${cliPath === undefined ? 'agy' : shellQuote(cliPath)} acp --login --disable-telemetry --gemini-dir ${shellQuote(agyGeminiDirOf(profileDir, accountId))}`
}
