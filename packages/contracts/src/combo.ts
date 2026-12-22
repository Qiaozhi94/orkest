/**
 * 执行组合的标识与显示名（spec FR-010 / design §4）。
 *
 * **两者分离**：
 * - `combo_ref` 确定性派生，承担相等判断与路由偏好（RoomRoutingPreference 依赖它，
 *   随机 id 会让偏好在重启后静默失配——CLAUDE.md 静默失效清单 8）；
 * - `combo_label` 是纯净函数生成、在派工那一刻固化进快照，渲染时**永不重算**
 *   ——这正是「配置被删除后历史组合名仍在」的实现方式。
 */

import type { ExecutorId } from './executor-events.ts'

/** 执行组合的输入（= 执行位置之外的四要素）。 */
export interface ComboInput {
  readonly executorId: ExecutorId
  /** 接入方式配置 id；只有一个接入方式时可省。 */
  readonly configId?: string
  /** 模型 id：原样使用 CLI 报告的 id，不美化。 */
  readonly model: string
  /**
   * 思考深度；缺省 = 执行器的默认深度。CLI 报告了可选深度的模型才出带深度的组合（claude 只在进程启动时生效，
   * 换深度即换组合、换成员、新起会话；BUG-20260929003）。
   */
  readonly effort?: string
}

/** 生成显示名所需的外部标签（不进 ref，只影响 label）。 */
export interface ComboDisplayNames {
  /** 适配器显示名，例如 `Claude Code`。 */
  readonly adapter: string
  /** 配置段显示名：**仅在该 adapter 存在多套接入方式时传入**。 */
  readonly config?: string
  /** 模型段是 {@link CLI_DEFAULT_MODEL} 时显示的 CLI 当前默认模型名（F008 FR-009）；缺省显示「当前默认模型（未读到）」，不卡住列表。 */
  readonly cliDefaultModel?: string
}

/** 派工时固化的组合快照（`Dispatch.combo_snapshot` 的契约形状）。 */
export interface ComboSnapshot extends ComboInput {
  readonly comboRef: string
  readonly comboLabel: string
  /** F055-CODE-011：模型为 CLI 默认别名时，当前已解析出的规范模型名（可选）。 */
  readonly cliDefaultModel?: string
}

/**
 * 「模型由 CLI 自己的当前默认决定」的组合模型段（F008 FR-009，开发期决策 D1）。
 *
 * zcode 的模型不可由 Orkest 选择（`session/setModel` 与 `session/create{model}` 都改写用户配置，静默失效 #17），
 * 组合只由执行器 + 深度构成。`parseComboRef` 要求模型段非空，所以用这个固定占位而不是空段——放开空段会让
 * `codex//` 这类残缺 ref 悄悄通过校验。**落盘后永远不能改**（#8：路由偏好按 ref 相等匹配）；适配器收到它一律丢掉，
 * 不下发给 CLI；显示名不出现它（见各执行器的组合事实）。
 */
export const CLI_DEFAULT_MODEL = 'default'

/** 组合显示名各段之间的分隔符（{@link comboLabelOf}；F048：前端由行标签推组标签时用它，不手写）。 */
export const COMBO_LABEL_SEPARATOR = ' · '

/** 缺失段在 ref 里是**空段**（不是占位符字面量）：见 `comboRefOf` 的歧义说明。 */
const SEPARATOR = COMBO_LABEL_SEPARATOR

/**
 * 段编码：把段内的分隔符与 `%` 转义，保证「拼起来的字符串」能唯一还原回四个段。
 *
 * 不转义时 `x/a/b-c/high` 既可能是 config=a、model=b/c，也可能是 config=a/b、model=c
 * ——两个不同组合共用一个路由标识，`RoomRoutingPreference` 就会把偏好用到错误的组合上
 * （检视 F002-CODE-010；同族问题见 CLAUDE.md 静默失效清单 8）。
 */
function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

/**
 * 确定性派生标识：`${executor_id}/${config_id}/${model}/${effort}`，**每段逐段转义**，
 * 缺省段留空段。
 *
 * 缺省段用空段而不是 `-`：`-` 是合法的 effort / configId 字面量，用它当占位符会让
 * 「深度就叫 `-`」与「没有深度」撞成同一个 ref。空段撞不上——任何非空值编码后都非空。
 * @param input - 组合四要素。
 */
export function comboRefOf(input: ComboInput): string {
  const optional = (value: string | undefined): string =>
    value === undefined || value.length === 0 ? '' : encodeSegment(value)
  return [encodeSegment(input.executorId), optional(input.configId), encodeSegment(input.model), optional(input.effort)].join('/')
}

/**
 * {@link comboRefOf} 的逆：四段、逐段 URI 解码、缺省段为空；不是合法 ref 返回 `undefined`。
 * F033 T052 从 core-service 移入契约包：core-domain 的可用性校验要从 ref 读出执行器与模型（区分「执行器离线」与「目录里没有」）。
 * @param ref - 组合标识。
 */
export function parseComboRef(ref: string): { executorId: string; configId?: string; model: string; effort?: string } | undefined {
  const parts = ref.split('/')
  if (parts.length !== 4) return undefined
  try {
    const [executorId, configId, model, effort] = parts.map(p => decodeURIComponent(p))
    if (!executorId || !model) return undefined
    return { executorId, model, ...(configId ? { configId } : {}), ...(effort ? { effort } : {}) }
  } catch { return undefined }
}

/** F041 UX-001：dsh 原生的模型段 `<provider>/<model>` 显示成「<provider> · <model>」（provider 取第一个 `/` 之前）；其余执行器原样。 */
function modelSegmentOf(input: ComboInput): string {
  const slash = input.model.indexOf('/')
  return input.executorId === DSH_NATIVE_EXECUTOR_ID && slash > 0 ? `${input.model.slice(0, slash)}${SEPARATOR}${input.model.slice(slash + 1)}` : input.model
}

/**
 * 生成显示名：`adapter · [配置 ·] 模型 [· 深度]`；模型段是 {@link CLI_DEFAULT_MODEL} 时显示「当前默认模型：<名>」（F008 FR-009）。
 *
 * 缺省段**省略而不是显示「默认」**：显示「默认」会让用户以为存在一个可选值。
 * @param input - 组合四要素。
 * @param display - 适配器 / 配置显示名。
 */
export function comboLabelOf(input: ComboInput, display: ComboDisplayNames): string {
  const parts = [display.adapter]
  if (display.config !== undefined && display.config.length > 0) parts.push(display.config)
  parts.push(input.model === CLI_DEFAULT_MODEL ? (display.cliDefaultModel === undefined ? '当前默认模型（未读到）' : `当前默认模型：${display.cliDefaultModel}`) : modelSegmentOf(input))
  if (input.effort !== undefined && input.effort.length > 0) parts.push(input.effort)
  return parts.join(SEPARATOR)
}

/**
 * 在派工那一刻固化组合：标识与显示名一并写进快照。
 * @param input - 组合四要素。
 * @param display - 适配器 / 配置显示名。
 */
export function freezeCombo(input: ComboInput, display: ComboDisplayNames): ComboSnapshot {
  return {
    ...input,
    comboRef: comboRefOf(input),
    comboLabel: comboLabelOf(input, display),
  }
}

/** 组合选择校验失败（F003 的 Dispatch 直接把它转成派工拒绝）。 */
export interface ComboSelectionError {
  readonly code: 'config_deleted'
  readonly message: string
}

/**
 * 校验组合选择：选中已删除的配置必须**拒绝**，不得静默回退到其它配置。
 * @param input - 组合四要素。
 * @param availableConfigIds - 当前仍然存在的配置 id 列表。
 */
export function validateComboSelection(
  input: ComboInput,
  availableConfigIds: readonly string[],
): ComboSelectionError | undefined {
  if (input.configId === undefined) return undefined
  if (availableConfigIds.includes(input.configId)) return undefined
  return {
    code: 'config_deleted',
    message: `配置已删除：${input.executorId} 的接入方式配置不存在，请重新选择（不会回退到其它配置）`,
  }
}

/**
 * dsh 原生的执行器 id（F041 design §3）：成员执行器、协调载体引用、运行时 tab 共用同一个 id，运行时面只有一个「dsh 原生」。
 */
export const DSH_NATIVE_EXECUTOR_ID = 'dsh-native'

/** dsh 原生的一条路由（provider × 模型；成员组合另带深度）。 */
export interface NativeComboRoute {
  readonly provider: string
  readonly model: string
  readonly effort?: string
}

/**
 * dsh 原生组合标识（F041 design §3 / DQ-006，F041-DOC-001 定死）：`comboRefOf({ executorId: 'dsh-native', model: '<provider>/<model>', effort })`，
 * 即 `dsh-native//<provider>%2F<model>/<effort>`。成员组合与协调载体共用这一形态；同名模型按 provider 区分（#8）。
 * **落盘后派生规则不得改变**（DR-002）。
 * @param route - provider、模型与可选深度。
 */
export function nativeComboRefOf(route: NativeComboRoute): string {
  return comboRefOf({ executorId: DSH_NATIVE_EXECUTOR_ID, model: `${route.provider}/${route.model}`, ...(route.effort === undefined || route.effort.length === 0 ? {} : { effort: route.effort }) })
}

/**
 * 从 dsh 原生引用读出路由；新形态（model 段 = `<provider>/<model>`，provider 取第一个 `/` 之前，模型 id 自带的 `/` 留在模型里）
 * 与 F005 旧形态（`dsh-native/<provider>/<model>/`，configId = provider）都认。不是原生引用、或没有 provider（如原生缺省
 * `dsh-native//default/`）返回 undefined。
 * @param ref - 组合标识。
 */
export function nativeRouteOf(ref: string): NativeComboRoute | undefined {
  const parsed = parseComboRef(ref)
  if (parsed?.executorId !== DSH_NATIVE_EXECUTOR_ID) return undefined
  const effort = parsed.effort === undefined ? {} : { effort: parsed.effort }
  if (parsed.configId !== undefined) return { provider: parsed.configId, model: parsed.model, ...effort }
  const slash = parsed.model.indexOf('/')
  if (slash <= 0 || slash === parsed.model.length - 1) return undefined
  return { provider: parsed.model.slice(0, slash), model: parsed.model.slice(slash + 1), ...effort }
}

/**
 * 旧载体引用的别名归一（F041 design §3，F041-DOC-021）：F005 旧形态 → 新形态；其余引用（新形态、非原生、原生缺省、不是合法 ref）原样返回。
 * 只用在**读出处**（Room 载体覆盖、全局缺省载体读出后、交给清单比较或界面之前）；已落盘的旧引用不改写（#7 / DR-002）。
 * @param ref - 组合标识。
 */
export function normalizeNativeRef(ref: string): string {
  const parsed = parseComboRef(ref)
  if (parsed?.executorId !== DSH_NATIVE_EXECUTOR_ID || parsed.configId === undefined) return ref
  return nativeComboRefOf({ provider: parsed.configId, model: parsed.model, ...(parsed.effort === undefined ? {} : { effort: parsed.effort }) })
}
