/**
 * `orkest-core-service` 的配置（F005 T032 立；F035 T013 改为 profile 承载，ADR-0010 修订记录）。
 *
 * 只有一层：插件的 Cordis `Config`（Schemastery），值写在当前 profile 的 `cordis.patch.yml` 中本行的 `config:`，
 * 由上游配置编辑器（`@deepseek-ai/dsh-config-editor`）编辑——写入前用 `resolveConfig()` 校验完整 Config，不过即拒、文件不动。
 * - `workspace`：普通字段，改了走 Loader 的正常生命周期（插件重启）。
 * - `coordinator.defaultCarrier`：**volatile** 字段，改了经 `loader/volatile-update` 热生效、插件不重启；读取点每次推荐开始时 `.get()`。
 * - F013：`tasks.keyPrefix`（任务编号前缀）与 `approval.defaultTier`（新建默认审批档）同为 volatile，在 dsh 设置「任务与协作」页改。
 *   默认档**只经 `defaultTierOf` 读**，且只在新建任务 / 新建独立会话不带档时与 `coreFacts` 显示时调用（静默失效 #49，
 *   `default-tier-registry.test.ts` 锁定）；已有记录的档位一概不读它。
 *
 * dsh 0.1.6 的 settings 用户层（namespace `orkest-core`，`installSection`）已移除：0.2.1 起插件配置由 profile 承载，
 * 旧值只提示、不迁移（F035 spec Q-001）。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { APPROVAL_TIERS, DEFAULT_NEW_APPROVAL_TIER } from '@qiaozhi/orkest-contracts'
import type { ApprovalTier } from '@qiaozhi/orkest-contracts'

export interface Config {
  /** 全局目录：F043 之前已派工的无项目工作沿用它（旧工作）；缺省为 dsh 进程的 cwd。 */
  workspace?: string
  /** F043：草稿目录根（绝对路径）；缺省 = profile 数据根下的 `orkest/scratch`。 */
  scratchRoot?: string
  coordinator?: CoordinatorConfig
  /** F013：任务编号。 */
  tasks?: { keyPrefix?: Volatile<string | undefined>; showKey?: Volatile<boolean | undefined> }
  /** F013：新建默认审批档（只用于新建，#49）。 */
  approval?: { defaultTier?: Volatile<ApprovalTier | undefined> }
}

/** 任务编号前缀的缺省与规则（F013 IR-001）：字母开头，字母数字，最多 10 个字符。 */
export const DEFAULT_KEY_PREFIX = 'ATL'
export const KEY_PREFIX_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,9}$/u

export interface CoordinatorConfig {
  /** 协调载体缺省（combo_ref，协调载体清单里的一项）；空 = dsh 原生缺省路由。热生效，每次推荐开始时 `.get()`。 */
  defaultCarrier?: Volatile<string | undefined>
}

/** 一个续字节（0x80–0xBF）的百分号转义。 */
const CONT = String.raw`%[89ABab][0-9A-Fa-f]`
/**
 * 一个合法 UTF-8 字符的百分号转义序列——与 `decodeURIComponent` 接受的集合一致（F035-CODE-002：只查两位十六进制会放过 `%FF`、
 * 截断的多字节序列、过长编码与代理区，Config 校验通过、协调调用才报 unknown_carrier）。表取自 UTF-8 的合法字节序列（RFC 3629 §4）。
 */
const PERCENT_UTF8 = [
  String.raw`%[0-7][0-9A-Fa-f]`,
  String.raw`%[Cc][2-9A-Fa-f]${CONT}`, String.raw`%[Dd][0-9A-Fa-f]${CONT}`,
  String.raw`%[Ee]0%[ABab][0-9A-Fa-f]${CONT}`, String.raw`%[Ee][1-9A-Ca-c]${CONT}${CONT}`,
  String.raw`%[Ee][Dd]%[89][0-9A-Fa-f]${CONT}`, String.raw`%[Ee][EFef]${CONT}${CONT}`,
  String.raw`%[Ff]0%(?:9[0-9A-Fa-f]|[ABab][0-9A-Fa-f])${CONT}${CONT}`, String.raw`%[Ff][1-3]${CONT}${CONT}${CONT}`,
  String.raw`%[Ff]4%8[0-9A-Fa-f]${CONT}${CONT}`,
].join('|')

/** 组合 ref 的一段：非 `/`、非 `%` 的字符，或解得开的百分号转义（`parseComboRef` 逐段 `decodeURIComponent`）。 */
const SEGMENT = `(?:[^/%]|${PERCENT_UTF8})`

/**
 * 协调载体缺省的写入校验（原 F005-CODE-012 的 `validateSettings`，F035 移进字段的 Config 校验）：空或纯空白 = 用 dsh 原生缺省；
 * 否则必须能被 `parseComboRef` 解析——恰好四段、执行器与模型两段非空。「在不在协调载体清单里」要探测才知道，仍在调用时判
 * （不在 → 协调调用明确落 failed(unknown_carrier)）。与 `parseComboRef` 的一致性由 `config-schema.test.ts` 锁定。
 */
export const DEFAULT_CARRIER_PATTERN = new RegExp(String.raw`^(?:\s*|${SEGMENT}+/${SEGMENT}*/${SEGMENT}+/${SEGMENT}*)$`)

const coordinator = z.object({
  defaultCarrier: z.string().pattern(DEFAULT_CARRIER_PATTERN)
    .description('协调者的缺省载体（执行组合引用：执行器/配置/模型/深度）；留空 = dsh 缺省模型')
    .volatile(),
})

const tasks = z.object({
  showKey: z.boolean().default(false).description('在任务列表和任务标题中显示任务编号').volatile(),
  keyPrefix: z.string().pattern(KEY_PREFIX_PATTERN).default(DEFAULT_KEY_PREFIX)
    .description('任务编号前缀：新建任务按「前缀-序号」编号（字母开头，字母或数字，最多 10 个字符）；改了只影响之后新建的任务')
    .volatile(),
})

const approval = z.object({
  defaultTier: z.union(APPROVAL_TIERS.map(t => z.const(t))).default(DEFAULT_NEW_APPROVAL_TIER)
    .description('新建任务 / 新会话的默认审批档；只影响之后新建的，已有任务与会话的档位不变')
    .volatile(),
})

export const Config = z.object({
  workspace: z.string().description('F043 之前已派工的无项目任务与独立会话所用的全局目录；留空 = dsh 进程当前目录'),
  scratchRoot: z.string().description('无项目任务与独立会话的草稿目录根（绝对路径）；留空 = profile 数据根下的 orkest/scratch'),
  coordinator,
  tasks,
  approval,
}) as unknown as z<Config>

/**
 * 当前的协调载体缺省（每次推荐开始时调用）。
 * @param config - 插件收到的（已解析的）Config。
 * @returns 非空的 combo_ref，或 undefined（用 dsh 原生缺省）。
 */
export function defaultCarrierOf(config: Config): string | undefined {
  const value = config.coordinator?.defaultCarrier?.get()
  return value === undefined || value.trim() === '' ? undefined : value
}

/**
 * 当前的任务编号前缀（编号链内每次新建时调用）。读不到按缺省；不合规（schema 已挡住，只有绕过校验写进引用才会出现）按缺省并打日志（design §3，F013-CODE-007）。
 * @param config - 插件收到的（已解析的）Config。
 * @param warn - 不合规时的日志出口。
 */
export function keyPrefixOf(config: Config, warn?: (message: string) => void): string {
  const value = config.tasks?.keyPrefix?.get()
  if (value === undefined) return DEFAULT_KEY_PREFIX
  if (KEY_PREFIX_PATTERN.test(value)) return value
  warn?.(`tasks.keyPrefix 不合规（读到 ${JSON.stringify(value)}），按缺省 ${DEFAULT_KEY_PREFIX} 编号`)
  return DEFAULT_KEY_PREFIX
}

/**
 * 新建默认审批档（F013 FR-004）。**只**在 `createOnce` / `startRoom` 请求不带档、以及 `coreFacts` 显示时调用（#49）；
 * 解读已有记录的档位一律用常量 `DEFAULT_APPROVAL_TIER`，不得调它。
 * @param config - 插件收到的（已解析的）Config。
 */
export function defaultTierOf(config: Config): ApprovalTier {
  const value = config.approval?.defaultTier?.get()
  return value !== undefined && (APPROVAL_TIERS as readonly string[]).includes(value) ? value : DEFAULT_NEW_APPROVAL_TIER
}
