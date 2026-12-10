/**
 * F013 T020（`FR-005`；design §2 / §3「执行器路径」/ §6「执行器」；文档检视 F013-DOC-008 / 012）——「执行器」设置页的纯模型。
 *
 * 执行器包没有客户端半边，它们的页由 core-ui 代绘：字段清单写在这里，与各包 `Config` schema 的 volatile 字段一致由测试锁定。
 * 页内按当前**在服务**的命名空间增减分组（`whileServed` 只注册一次，DOC-008）。路径：runner 的 `cliPaths.<id>` 与执行器自己的
 * 路径并列，runner 的优先（`runner-local/src/detect.ts:45`），旁边写明哪一项生效（DOC-012）。目录字段（OpenCode `configRoot`、
 * zcode `sessionDbRoot`）不设 volatile、只读，值取运行时视图的 `effectiveConfig`。只算数据，不渲染。
 * @module @qiaozhi/orkest-core-ui/client/settings/executors-model
 */
import type { FieldWrite } from '@qiaozhi/orkest-contracts'

export const EXECUTORS_SECTION = { id: 'orkest-executors', order: 31, label: '执行器' } as const
export const RUNNER_NS = 'orkest-runner-local'
export const SHARED_NS = 'orkest-executor-shared'
/** 去插件面板时打开的 bundle：共享层与本机运行时两行所在的包——F041 起并入 Orkest Core（design §2.4）。 */
export const EXECUTOR_ROWS_BUNDLE = '@qiaozhi/orkest-core'

export interface FieldSpec {
  readonly key: string
  readonly label: string
  /** `elsewhere`（F050 / F054）：配置项在运行时页管理，这里只显示位置。 */
  readonly kind: 'text' | 'number' | 'elsewhere'
  readonly effect: string
  /** CLI 路径字段：旁边并列 runner 的 `cliPaths.<id>` 与「哪一项生效」。 */
  readonly cliPath?: true
  readonly placeholder?: string
}

export interface ReadonlySpec {
  readonly key: string
  /** 运行时视图 `effectiveConfig` 里的标签（各执行器 `index.ts` 的 effectiveConfig）。 */
  readonly label: string
  /** F047：插件按固定规则推导的生效值、不是配置项（agy 私有目录 = profile 数据根下 orkest/agy-home/.gemini）；`key` 只作标识。 */
  readonly derived?: true
}

export interface GroupSpec {
  readonly ns: string
  readonly title: string
  /** 执行器组的执行器 id（共享层组没有）。 */
  readonly executorId?: string
  readonly fields: readonly FieldSpec[]
  readonly readonly: readonly ReadonlySpec[]
}

const PATH_EFFECT = '下一次探测与拉起生效'
const AGY_ACCOUNTS_ELSEWHERE = '在 运行时 › agy 里管理：添加、改名、删除与逐个登录（每个账号一个私有目录）'
const RANGE: FieldSpec = { key: 'verifiedRange', label: '已验证版本范围', kind: 'text', effect: '下一次探测按新范围判断版本是否受支持', placeholder: '缺省' }
const STOP: FieldSpec = { key: 'stopEscalationMs', label: '停止升级等待（毫秒）', kind: 'number', effect: '下一次停止生效：请求停止后等这么久仍未停就强制结束' }

export const EXECUTOR_GROUPS: readonly GroupSpec[] = [
  {
    ns: SHARED_NS, title: '共享层', fields: [
      { key: 'idleRecycleMinutes', label: '空闲回收（分钟）', kind: 'number', effect: '下一次扫描生效；0 = 不回收。改小后，已空闲够久的成员会在一分钟内被回收' },
      { key: 'probeTimeoutMs', label: '探测超时（毫秒）', kind: 'number', effect: '下一次探测生效' },
    ], readonly: [],
  },
  { ns: RUNNER_NS, title: '本机运行时', fields: [{ key: 'defaultTimeoutMs', label: '命令缺省超时（毫秒）', kind: 'number', effect: '下一次运行生效；留空 = 运行时自己的缺省' }], readonly: [] },
  {
    ns: 'orkest-executor-codex', executorId: 'codex', title: 'Codex', fields: [
      { key: 'cliPath', label: 'CLI 路径', kind: 'text', effect: PATH_EFFECT, cliPath: true, placeholder: '自动查找（环境变量 → PATH）' },
      RANGE,
      STOP,
      { key: 'accounts', label: '额外账号', kind: 'elsewhere', effect: '账号在 运行时 › Codex 管理' },
    ], readonly: [],
  },
  { ns: 'orkest-executor-claude-code', executorId: 'claude-code', title: 'Claude Code', fields: [{ key: 'cliPath', label: 'CLI 路径', kind: 'text', effect: PATH_EFFECT, cliPath: true, placeholder: '自动查找（环境变量 → PATH）' }, RANGE, STOP], readonly: [] },
  {
    ns: 'orkest-executor-opencode', executorId: 'opencode', title: 'OpenCode',
    fields: [{ key: 'binary', label: 'CLI 路径', kind: 'text', effect: PATH_EFFECT, cliPath: true, placeholder: '自动查找（OPENCODE_BIN → PATH）' }, RANGE],
    readonly: [{ key: 'configRoot', label: '私有配置目录' }],
  },
  {
    ns: 'orkest-executor-zcode', executorId: 'zcode', title: 'zcode',
    fields: [{ key: 'binary', label: 'CLI 路径', kind: 'text', effect: PATH_EFFECT, cliPath: true, placeholder: '自动查找（PATH）' }, RANGE, { key: 'turnIdleTimeoutMs', label: '单轮空闲超时（毫秒）', kind: 'number', effect: '下一轮生效' }],
    readonly: [{ key: 'sessionDbRoot', label: '私有会话库目录' }],
  },
  // F047：私有目录由 profile 数据根推导（<profile>/orkest/agy-home/.gemini），不是配置项，只读显示插件报的生效值。
  {
    ns: 'orkest-executor-agy', executorId: 'agy', title: 'agy',
    fields: [
      { key: 'binary', label: 'CLI 路径', kind: 'text', effect: PATH_EFFECT, cliPath: true, placeholder: '自动查找（AGY_BIN → PATH）' },
      // F050 UX-001：账号（缺省账号显示名与额外账号列表）在运行时页 agy tab 里管理，这里只给指向。
      { key: 'label', label: '缺省账号显示名', kind: 'elsewhere', effect: AGY_ACCOUNTS_ELSEWHERE },
      { key: 'accounts', label: '额外账号', kind: 'elsewhere', effect: AGY_ACCOUNTS_ELSEWHERE },
    ],
    readonly: [{ key: 'privateDir', label: '私有目录', derived: true }],
  },
  // F041：dsh 原生成员执行器随 Core 装载；入口按「插件配置 dshBin → DSH_BIN → 宿主安装」取，不经 runner 的 cliPaths（所以不是 cliPath 字段）。
  {
    ns: 'orkest-executor-dsh-native', executorId: 'dsh-native', title: 'dsh',
    fields: [{ key: 'dshBin', label: 'dsh 入口（bin.js）', kind: 'text', effect: PATH_EFFECT, placeholder: '自动（DSH_BIN → 宿主自己的 dsh 安装）' }],
    readonly: [],
  },
]

export const EXECUTOR_NAMESPACES: readonly string[] = EXECUTOR_GROUPS.map(g => g.ns)

export const EXECUTORS_COPY = {
  plugins: '启用、停用、安装在 dsh 插件面板',
  pluginsMissing: '没有找到 dsh 插件面板',
  runnerPath: 'runner 的路径',
  readonlyNote: '改这个目录会让隔离前提在运行中变化，请在 profile 配置里改并重启',
  readonlyUnknown: '读不到（执行器没有在运行，或运行时视图还没读到）',
  numberInvalid: '请填数字',
  precedence: {
    runner: 'runner 的路径优先，执行器自己的路径此时不起作用',
    own: '生效：执行器自己的路径',
    auto: '两处都没设：按环境变量与 PATH 自动查找',
  },
  empty: '没有在运行的执行器：在 dsh 插件面板里启用执行器后，这里会出现对应的设置',
} as const

/** 当前在服务的分组（按固定顺序；共享层与本机运行时在前）。 */
export function servedGroupsOf(served: ReadonlySet<string>): readonly GroupSpec[] {
  return EXECUTOR_GROUPS.filter(g => served.has(g.ns))
}

const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {})

/** 表单里显示的字符串（缺省 / 坏值为空串）。 */
export function fieldTextOf(value: unknown, key: string): string {
  const v = objectOf(value)[key]
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
}

/** runner 的 `cliPaths.<executorId>`（没设为空串）。 */
export function runnerPathOf(runnerValue: unknown, executorId: string): string {
  const v = objectOf(objectOf(runnerValue)['cliPaths'])[executorId]
  return typeof v === 'string' ? v : ''
}

/** 哪一项生效（DOC-012）：runner 的路径优先；都没设按环境变量与 PATH。 */
export function pathPrecedenceOf(runnerPath: string, ownPath: string): keyof typeof EXECUTORS_COPY.precedence {
  if (runnerPath.trim() !== '') return 'runner'
  return ownPath.trim() !== '' ? 'own' : 'auto'
}

/**
 * 一个字段改完（失焦）要写什么：没变 → 不写；留空 → 清除（回到缺省）；数字字段非数字 → 写明、不写。
 * 数值范围（如非负、正数）交给 schema 校验，失败时页面显示 schema 原文。
 */
export function fieldWriteOf(ns: string, path: readonly string[], kind: 'text' | 'number', input: string, current: string, revision: number | undefined): { readonly kind: 'none' } | { readonly kind: 'invalid'; readonly text: string } | { readonly kind: 'write'; readonly write: FieldWrite } {
  const text = input.trim()
  if (text === current.trim()) return { kind: 'none' }
  if (text === '') return { kind: 'write', write: { ns, path, value: undefined, revision } }
  if (kind === 'number') {
    const n = Number(text)
    if (!Number.isFinite(n)) return { kind: 'invalid', text: EXECUTORS_COPY.numberInvalid }
    return { kind: 'write', write: { ns, path, value: n, revision } }
  }
  return { kind: 'write', write: { ns, path, value: text, revision } }
}

/** 只读目录的值：取运行时视图里该执行器 `effectiveConfig` 同标签的一项；没有为 undefined。 */
export function readonlyValueOf(executors: readonly { readonly executorId: string; readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[] }[], executorId: string, label: string): string | undefined {
  return executors.find(e => e.executorId === executorId)?.effectiveConfig?.find(i => i.label === label)?.value
}
