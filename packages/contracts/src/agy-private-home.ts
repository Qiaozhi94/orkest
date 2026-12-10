/**
 * F047 FR-002 / FR-007、F050 FR-002 / FR-003——agy 成员私有 HOME 与执行器 id 的规则（唯一一处定义）：执行器插件拉起
 * （`--gemini-dir <私有 HOME>/.gemini`）、运行时页的登录命令与账号行、运行时 tab 的家族合并都从这里取，不各写一份
 * （design §2：core-ui / core-domain 不 value-import 执行器插件，#5）。
 * 纯字符串拼接（浏览器侧也用，不依赖 `node:path`、不做文件系统 I/O）；v0.1 只有本机 runner，路径一律 POSIX。
 *
 * 账号：缺省账号（省略 `accountId`）的执行器 id 为 `agy`、私有 HOME 为 `<profileDir>/orkest/agy-home`（F047 原样，#8 不迁移）；
 * 额外账号 `<id>` 的执行器 id 为 `agy-<id>`、私有 HOME 为 `<profileDir>/orkest/agy-accounts/<id>`（与缺省并列、互不嵌套）。
 */

/** 缺省账号的执行器 id，也是 agy 家族的运行时 tab key（F047）。 */
export const AGY_FAMILY_ID = 'agy'

/** 缺省账号私有 HOME 在 profile 数据根下的相对位置。 */
export const AGY_HOME_SUBDIR = 'orkest/agy-home'

/** 额外账号私有 HOME 的父目录（相对 profile 数据根）。 */
export const AGY_ACCOUNTS_SUBDIR = 'orkest/agy-accounts'

/** 额外账号 id：小写字母、数字与连字符，长度 1–24（F050 FR-001）；`default` 另行保留。 */
export const AGY_ACCOUNT_ID_PATTERN = /^[a-z0-9-]{1,24}$/u

/** 保留的账号 id（缺省账号的占位，不得登记成额外账号）。 */
export const AGY_RESERVED_ACCOUNT_ID = 'default'

/**
 * 账号 id 不合规的原因；合规返回 `undefined`。原因含「长度 / 字符 / default」之类关键词，界面与日志原样展示。
 * @param id - 待登记的账号 id。
 */
export function agyAccountIdProblem(id: string): string | undefined {
  if (id.length === 0) return '账号 id 不能为空（长度 1–24）'
  if (id.length > 24) return `账号 id「${id}」超过 24 个字符（长度 1–24）`
  if (id === AGY_RESERVED_ACCOUNT_ID) return '账号 id 不能是 default（保留给缺省账号）'
  if (!AGY_ACCOUNT_ID_PATTERN.test(id)) return `账号 id「${id}」含不允许的字符（格式：只能用小写字母、数字与连字符）`
  return undefined
}

function checked(accountId: string): string {
  const problem = agyAccountIdProblem(accountId)
  if (problem !== undefined) throw new Error(problem)
  return accountId
}

/**
 * 账号的执行器 id：缺省 `agy`，额外账号 `agy-<id>`。
 * @param accountId - 额外账号 id；省略 = 缺省账号。
 * @throws 账号 id 不合规时。
 */
export function agyExecutorIdOf(accountId?: string): string {
  return accountId === undefined ? AGY_FAMILY_ID : `${AGY_FAMILY_ID}-${checked(accountId)}`
}

/**
 * 反查：执行器 id 属于 agy 家族时返回账号 id（缺省账号为空字符串），否则 `undefined`（含 `agyx`、`agy-` 与不合规后缀）。
 * @param executorId - 执行器 id。
 */
export function agyAccountOfExecutor(executorId: string): string | undefined {
  if (executorId === AGY_FAMILY_ID) return ''
  if (!executorId.startsWith(`${AGY_FAMILY_ID}-`)) return undefined
  const id = executorId.slice(AGY_FAMILY_ID.length + 1)
  return agyAccountIdProblem(id) === undefined ? id : undefined
}

/** 执行器是否属于 agy 家族（缺省或额外账号）。 */
export function isAgyFamily(executorId: string): boolean {
  return agyAccountOfExecutor(executorId) !== undefined
}

/**
 * 私有 HOME：缺省 `<profileDir>/orkest/agy-home`，额外账号 `<profileDir>/orkest/agy-accounts/<id>`（`profileDir` 末尾的 `/` 不重复）。
 * @param profileDir - dsh profile 数据根。
 * @param accountId - 额外账号 id；省略 = 缺省账号。
 * @throws 账号 id 不合规时。
 */
export function agyPrivateHomeOf(profileDir: string, accountId?: string): string {
  const root = profileDir.replace(/\/+$/u, '')
  return accountId === undefined ? `${root}/${AGY_HOME_SUBDIR}` : `${root}/${AGY_ACCOUNTS_SUBDIR}/${checked(accountId)}`
}

/**
 * 成员拉起与登录用的 `--gemini-dir`：`<私有 HOME>/.gemini`。
 * @param profileDir - dsh profile 数据根。
 * @param accountId - 额外账号 id；省略 = 缺省账号。
 */
export function agyGeminiDirOf(profileDir: string, accountId?: string): string {
  return `${agyPrivateHomeOf(profileDir, accountId)}/.gemini`
}
