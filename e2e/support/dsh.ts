/**
 * 浏览器 E2E 的真实宿主：用专用 profile（`orkest-e2e`，dsh-base + dsh-web-app，link 本仓库的包）起一个 dsh，
 * 以 `--patch` 叠加 Orkest 的 row 与 E2E 替身执行器，并把 **storage 与 session 的根目录改到临时目录**——
 * 每个用例一份干净数据，不碰本机 `~/.dsh` 下的真实记录。
 *
 * 默认跳过（需本机 dsh）：`ORKEST_E2E=1` 开启；`DSH_BIN` 指定 dsh 的 `bin.js`；profile 由 {@link ensureProfile}
 * 自动建好并 link 到当前检出（见 `e2e/README.md`）。本文件是测试代码，直接起子进程不受静默失效清单 #1 约束
 * （#1 只约束 runner-local 与执行器适配器）。
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { assertDshVersion, dshBinOf } from '../../tools/dsh-pin.mjs'
import { bootOnFreePort } from './boot-port.ts'
import { normalizeProfileBundles, rowsOfBundles } from './bundles.ts'
import { realClaudeSkip } from './real-claude.ts'
import { smokeCliSkip } from './smoke-cli-selection.ts'
import { dismissPreviewNotice } from './welcome-notice.ts'

/**
 * dsh 入口：只经 `tools/dsh-pin.mjs` 解析（`DSH_BIN` 或由钉住版本推出的独立工作树，F052 FR-003）；建 profile、起实例前
 * {@link assertDshVersion} 断言 dsh 与 cordis 版本等于钉住值，跑错版本当场失败而不是在旧版上跑绿。
 */
export const DSH_BIN = dshBinOf()
export const E2E_PROFILE = process.env.ORKEST_E2E_PROFILE ?? 'orkest-e2e'
/**
 * dsh 的 home（F035 FR-009）：服从 `DSH_HOME`，与 dsh CLI 自己的解析一致；子进程继承同一环境变量。
 * 同一 home 下第一个启动的 profile 会消费全局 `settings.yaml` 的一次性导入——开发与测试一律设隔离的 `DSH_HOME`。
 */
export const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')

/**
 * 隔离 home 没有模型凭据：dsh 每次开页都弹「Add an API key」引导（「稍后配置」不持久化），挡住全部点击。
 * 只在设了 `DSH_HOME`、环境里又没有 `DEEPSEEK_API_KEY` 时给子进程一个占位 key。把占位 provider 的缺省地址指向本地，
 * 让 dsh 从内置目录发现模型，避免启动或停机等待公网模型列表。显式传入的 provider 仍由对应的用例配置。
 */
export const PLACEHOLDER_PROVIDER: Record<string, string> = process.env.DSH_HOME !== undefined && process.env.DEEPSEEK_API_KEY === undefined
  ? { DEEPSEEK_API_KEY: 'orkest-e2e-placeholder', DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL ?? 'http://127.0.0.1:9' }
  : {}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** profile 里 link 的包：Core 三件 + 执行器共享层 + 替身执行器（contracts 是它们的类型 / 值依赖）。 */
export const LINKED = [
  'packages/contracts', 'packages/runner-local', 'packages/executor-shared', 'packages/executor-codex', 'packages/executor-claude-code',
  'packages/core-storage', 'packages/core-service', 'packages/core-ui', 'e2e/support/fake-executor',
  // F007：OpenCode 执行器插件与它的两个库（executor-acp、host-tools-stub 不占 row）。
  'packages/host-tools-stub', 'packages/executor-acp', 'packages/executor-opencode',
  // F008 T016：zcode 执行器插件（自有 app-server 族，不依赖 executor-acp）。
  'packages/executor-zcode',
  // F033 D-015：检测映射与版本解析的库包（runner-local 与三个执行器共用，不占 row）。
  'packages/cli-detection',
  // F016 T012：会话日志读取的库包（core-service 与 Evidence 共用，不占 row）。
  'packages/session-log-reader',
  // F009：只有服务端的 Evidence 替身；链接进 profile 不等于装载——只有 capabilityFixture 的 spec 才挂它的 row。
  'e2e/support/fake-evidence',
  // F015 T025：Artifact 插件（可选能力）。同样只链接：只有 `artifact: true` 的用例才挂它的 row（缺省不挂 = 未安装态）。
  'packages/artifact',
  // F020 T018：通知插件（可选能力）。同样只链接：只有 `notify: true` 的用例才挂它的 row（缺省不挂 = 未安装态）。
  'packages/notify',
  // F035 T017（DQ-002）：Core bundle 作为 profile 的 bundle 层装入（排在 base / web-app 之后），不再用 `--patch` 挂——
  // 0.2.1 的配置编辑器拒绝写被命令行覆盖层遮住的行。
  'bundle',
]

/**
 * F016 T033：真实 Evidence 插件与替身（`e2e/support/fake-evidence`）同名 `@qiaozhi/orkest-evidence`，同一 profile 只能链接其一——
 * `evidence: true` 的用例用独立 profile（`<E2E_PROFILE>-evidence`），链接 `packages/evidence` 代替替身。
 */
export const E2E_EVIDENCE_PROFILE = `${E2E_PROFILE}-evidence`
const LINKED_WITH_EVIDENCE = LINKED.map(p => (p === 'e2e/support/fake-evidence' ? 'packages/evidence' : p))

/** F036：启动门控补丁（门控行 + `webserver.inject` 覆盖），挂在用例补丁之后。 */
export const STARTUP_GATE_PATCH = join(REPO, 'packages/executor-shared/startup-gate.patch.yml')

/** 启动与 `--dump-config` 共用的补丁参数：用例补丁在前，启动门控补丁在后（F036 T010 断言组合结果）。 */
export function patchArgsOf(patch: string): string[] {
  return ['--patch', patch, '--patch', STARTUP_GATE_PATCH]
}

/** Orkest Core bundle 的包名（`bundle/package.json`）。 */
export const CORE_BUNDLE = '@qiaozhi/orkest-core'

const BUILD_HINT = 'pnpm run build:core-service && pnpm run build:artifact && pnpm run build:evidence && pnpm run build:notify && pnpm run build:client'

/** 跑真实 dsh 的前置（dsh 在、浏览器半边已构建）；缺了返回原因。真实 CLI 冒烟（T030）也用它。 */
export function e2eBuildMissing(): string | undefined {
  if (!existsSync(DSH_BIN)) return `找不到 dsh：${DSH_BIN}（用 DSH_BIN 指定 bin.js）`
  const built = ['packages/core-ui/lib/client.js', 'packages/core-service/lib/client.js', 'packages/core-service/lib/index.js', 'packages/artifact/lib/client.js', 'packages/artifact/lib/index.js', 'packages/evidence/lib/client.js', 'packages/evidence/lib/index.js', 'packages/notify/lib/client.js', 'packages/notify/lib/index.js']
  for (const lib of built) {
    const file = join(REPO, lib)
    if (!existsSync(file)) return `${lib} 未构建：先 ${BUILD_HINT}`
    // 构建产物比源码旧 = dsh 装的是旧代码：改了源码却没重建，测出来的不是当前实现（实测踩过）。
    const src = join(REPO, lib.split('/lib/')[0] as string, 'src')
    if (newestMtime(src) > statSync(file).mtimeMs) return `${lib} 比 src 旧：先 ${BUILD_HINT}`
  }
  return undefined
}

function newestMtime(dir: string): number {
  let newest = 0
  for (const name of readdirSync(dir, { recursive: true }).map(String)) {
    if (!/\.tsx?$/.test(name)) continue
    newest = Math.max(newest, statSync(join(dir, name)).mtimeMs)
  }
  return newest
}

/** 浏览器 E2E 的跳过原因；返回 `undefined` 表示可以跑。 */
export function e2eSkipReason(): string | undefined {
  if (process.env.ORKEST_E2E !== '1') return '未设 ORKEST_E2E=1：浏览器 E2E 默认跳过（需本机 dsh；ci:local 会开启）'
  return e2eBuildMissing()
}

const profilesReady = new Set<string>()

/**
 * 把 e2e profile 的 link 指向**当前检出**（每个进程一次）：ci:local 在临时副本里跑时测的是副本自己的代码，
 * 而不是上一次 link 的目录。profile 不存在时由 `dsh plugin add` 新建；bundles 补上 dsh-web-app（Web 服务在那里）。
 */
export function ensureProfile(profile: string = E2E_PROFILE, keepBundles: readonly string[] = [], extraPlugins: readonly string[] = []): void {
  const claudeSkip = realClaudeSkip('claude-code')
  if (claudeSkip !== undefined && keepBundles.includes('@qiaozhi/orkest-executor-claude-code')) throw new Error(claudeSkip)
  const ready = `${profile}|${keepBundles.join(',')}|${extraPlugins.join(',')}`
  if (profilesReady.has(ready)) return
  assertDshVersion(DSH_BIN)
  const linked = profile.startsWith(E2E_EVIDENCE_PROFILE) ? LINKED_WITH_EVIDENCE : LINKED
  execFileSync(process.execPath, [DSH_BIN, 'plugin', '--profile', profile, 'add', ...linked.map(p => join(REPO, p)), ...extraPlugins], {
    env: { ...process.env, NO_PROXY: '*', no_proxy: '*' }, stdio: 'pipe',
  })
  // 顺序：base → web-app → Orkest Core（Core 的 patch 要停用 web-app 的 ui-sidebar 行，必须排在它之后）。`dsh plugin add` 会把新链接的
  // bundle 追加到末尾，web-app 若是后补的就会排到 Core 后面，所以每次整理一遍。
  // F013 T003：可选 Orkest 包声明了 dsh.bundle，全新 profile 上 plugin add 会把它们自动加成 bundle 层，与 --patch 重复插行——
  // 缺省一律剔除；`keepBundles` 显式要求的（F013 旅程）才装回，排在 Core 之后。
  normalizeProfileBundles(join(DSH_HOME, 'profiles', profile, 'package.json'), keepBundles)
  profilesReady.add(ready)
}

export interface StartOptions {
  /**
   * 兼容参数（F035 起无作用）：Core 的 row 一律来自 profile 的 bundle 层（`bundle/cordis.patch.yml`，T028 验它本身），
   * overlay 只补执行器共享层、替身执行器、行配置与临时存储根。
   */
  readonly bundle?: boolean
  /**
   * `'real'`：挂未暂停的本机真实适配器（OpenCode、zcode 另由 `opencode`、`zcode` 开启）（经 runner-local → `ctx.subprocess`，**花 CLI 额度**），
   * 供真实环境验收（T029）与真实 CLI 冒烟（T030）；缺省 `'fake'`：替身执行器。
   */
  readonly executors?: 'fake' | 'real'
  /**
   * F007：`real` 时额外挂 OpenCode 执行器（缺省不挂）。只由 F007 的冒烟开启——多一个真实执行器会改变派工目标与协作元信息，
   * 其它 Feature 的冒烟里模型可能把建议给到 OpenCode 组合（实测：F009 T031 推荐变成「OpenCode · gpt-5.6-luna」）。
   */
  readonly opencode?: boolean
  /** BUG-20261020002：替身执行器目录追加的模型数（`{ "<id>": N }`，经控制文件，启动时即生效）。 */
  readonly bulkModels?: Readonly<Record<string, number>>
  /** F040 T032：报文本交接通道的替身执行器 id（经控制文件，启动时即生效）。 */
  readonly textBlock?: readonly string[]
  /** F008：`real` 时额外挂 zcode 执行器（缺省不挂，理由同 `opencode`）。只由 F008 的冒烟开启。 */
  readonly zcode?: boolean
  /**
   * F009：协调者的全局默认载体（`orkest-core-service` 的 `coordinator.defaultCarrier`）。指到替身组合时协调调用走
   * `runSealed`，替身不支持封闭执行 → 立即失败，结果确定、不出网；缺省不设（dsh 原生载体，会用本机配置的模型）。
   */
  readonly coordinatorCarrier?: string
  /** F009：挂上只有服务端的 Evidence 替身（`e2e/support/fake-evidence`），行为经控制文件的 `capability` 字段改。 */
  readonly capabilityFixture?: boolean
  /**
   * F015 T025：挂 Artifact 插件的 row（`@qiaozhi/orkest-artifact`，资源视图）。缺省不挂——既有用例断言「资源视图由 Artifact
   * 提供，当前未安装」；卸载用例经 {@link Dsh.setArtifact} 在两次启动之间去掉 / 加回这一行（AC-014）。revision 内容在
   * dsh-base 的 attachment-local（`<DSH_HOME>/attachments/v1`，内容寻址，跨用例共用不串数据）。
   */
  readonly artifact?: boolean
  /**
   * F020 T018：挂通知插件的 row（`@qiaozhi/orkest-notify`：竖栏通知入口、收件箱与页内提示；服务端读 Core 的 `orkestAttention`）。
   * 缺省不挂——不挂时工作面没有通知入口（Core-only 组合，`e2e/notify-bundle.spec.ts`）。
   */
  readonly notify?: boolean
  /** F020 T104：通知插件行的配置（`orkest-notify` 的 `config:`，如 `{ kinds: { decide: false } }`）；缺省不写（插件缺省值）。 */
  readonly notifyConfig?: Readonly<Record<string, unknown>>
  /**
   * F036：等就绪的上限（缺省 60 秒）。启动门控等冲突重试结算才让 Web 监听：用例故意让某会话的写锁一直被占时，
   * 重试约 60 秒走完门才开，要放宽。
   */
  readonly bootTimeoutMs?: number
  /**
   * F015：按行 id 停用的行（patch 方言的 `disabled: true`，loader 跳过该行）——模拟卸载某个插件（如 `orkest-artifact`），
   * 数据目录照旧。由 {@link Dsh.setRowsDisabled} 在运行中改，下次重启生效。
   */
  readonly disabledRows?: readonly string[]
  /**
   * F016 T033：挂真实 Evidence 插件的 row（`orkest-evidence`），用独立 profile {@link E2E_EVIDENCE_PROFILE}（与 `capabilityFixture` 互斥）。
   * 卸载用例经 {@link Dsh.setEvidence} 在两次启动之间去掉 / 加回这一行（AC-015），数据目录不动。
   */
  readonly evidence?: boolean
  /**
   * BUG-20261012001：预期 `orkest-core-service` 停在 pending（例如停用了执行器共享层）。就绪条件改为「Web 地址 + 启动日志里
   * core-service 的 pending 诊断」，不等 `core-service ready`、不验启动门控（没有执行器共享层时门控直接放行）。
   */
  readonly corePending?: boolean
  /** F014：替身执行器控制文件的初始键（见 `fake-executor` 的 `F014Control`），启动时即生效；运行中用 {@link Dsh.setControl} 改。 */
  readonly control?: Readonly<Record<string, unknown>>
  /**
   * F041：启用 Core 里的 dsh 原生成员执行器行（缺省停用：不可用态）。测「可用」态的用例才开，且须把它的 provider 路由指向脚本化替身，
   * 不得调用真实模型。
   */
  readonly dshNative?: boolean
  /**
   * F041：`dshNative` 时必填——成员用的 provider 路由（YAML：所属 profile 用户层的 `llm-pi-ai` 等顶层项）与它要的环境变量。缺省用脚本化
   * provider（`fake-llm.ts` 的 {@link fakeRoute}）；真实 provider 的用例（opendesign-go）给自己的路由，key 只从启动环境来（凭据层优先取
   * 环境变量，不落盘）。路由写进所属 profile 用户层（私有成员 profile 每次拉起前从所属 profile 同步，design §2.3），profile 名另加 `-n`
   * （用户层与私有成员 profile 不漏到别的用例）。dsh 内置的 deepseek-official 路由仍会广告，但只有占位 key，用例不得派给它。
   */
  readonly nativeRoute?: {
    readonly yaml: string
    readonly env?: Readonly<Record<string, string>>
    readonly ids: readonly string[]
    /**
     * 写进隔离 `DSH_HOME` 的 `.credentials.yaml`（`refs`）的**假**凭据（只给脚本化 provider 用）：dsh 的 `ctx.subprocess` 会从子进程环境里
     * 剔除名字像凭据的变量（`/KEY|PASSWORD|SECRET|TOKEN/i`，dsh `scrubbedParentEnv`），原生成员进程只能从 `DSH_HOME` 级凭据层拿到 key。
     * 只在显式设了 `DSH_HOME`（隔离 home）时写，否则报错——不碰日用 `~/.dsh`。
     */
    readonly credentials?: Readonly<Record<string, string>>
  }
  /** F014：`orkest-executor-shared` 行的配置（如 `{ idleRecycleMinutes: 1 }`；F041 起该行在 Core bundle 里，这里写成对它的覆盖）。 */
  readonly executorSharedConfig?: Readonly<Record<string, unknown>>
  /**
   * F014：额外装的行（按包名，只限已链接的包；配 `disabledRows` 造「已安装但停用」，缺依赖时是「不可用」）。
   * F041：`inject` 给该行追加一个永远不会有人提供的服务名即造出「已装但一直没就绪」——执行器共享层（含 `orkestRunner`）并入 Core 后，
   * 不能再靠「不装 runner」让真实执行器行停在 pending（否则它会探测本机真实 CLI）。
   */
  readonly extraRows?: readonly { readonly id: string; readonly name: string; readonly inject?: readonly string[] }[]
  /** 隔离预览可额外链接只负责打开样本的客户端插件。 */
  readonly extraPlugins?: readonly string[]
  /**
   * F013 T003（F013-DOC-021）：以 **bundle 层**装回的可选 Orkest bundle（包名，见 `bundle/optional-bundles.json`）。写设置与
   * 插件面板按包列出都要求 bundle 层（命令行覆盖层插入的行写不进设置，T001 ①）。这些 bundle 自带的行不再经 `--patch` 插入；
   * 用独立的 profile 名，不与缺省剔除的用例共用 profile。
   */
  readonly bundles?: readonly string[]
  /**
   * F013 T101：`orkest-core-service` 行的配置写进 profile **用户层**（`<profile>/cordis.patch.yml`，每次启动重写），不经 `--patch`：
   * 覆盖层改动过的行在 dsh 设置里写不进（`overridden by a home patch or command-line overlay`），「任务与协作」页要能写。
   * 用独立的 profile 名（设置页写进用户层的值不漏到别的用例）。
   */
  readonly coreConfigInUserLayer?: boolean
  /** 仅显式指定时注入视觉样本的偏好，普通用例保持产品缺省。 */
  readonly taskDefaults?: { readonly showKey: boolean; readonly defaultTier: 'strict' | 'standard' | 'auto' }
  /**
   * F046 T902：合并进 dsh 子进程环境的变量（最后合并）。主机终端旅程用它把 `HOME` 指到临时目录——右栏终端的 shell 与真实
   * codex / claude 探测都继承它：CLI 看到的是未登录的空 home，回车执行登录命令也碰不到用户真实的 `~/.codex` / `~/.claude`（#9）。
   */
  readonly processEnv?: Readonly<Record<string, string>>
  /**
   * BUG-20261201001：额外信任的主机名（`--trusted-host <名字>:<端口>`，端口取本次启动的）。用例在浏览器里把这个名字解析到 127.0.0.1
   * （Chromium `--host-resolver-rules`），即可模拟「网页在别的电脑上打开」：页面地址不是回环名，dsh 目录选择也因信任了远程主机名而是浏览形态。
   */
  readonly trustedHostNames?: readonly string[]
  /**
   * F044 T056：装自维护的 ds-harness-remote Host 插件（目录须已构建），行配置写成对其 bundle 行的覆盖（`config` 原样写入）。
   * 用独立的 profile（名字加 `-r`）：插件链接与它的 bundle 层不进其它用例的 profile。
   */
  readonly remoteHost?: { readonly pluginDir: string; readonly config: Readonly<Record<string, unknown>> }
}

function executorRows(options: StartOptions): string {
  if (options.executors !== 'real') return `    - id: orkest-e2e-fake-executor
      name: '@qiaozhi/orkest-e2e-fake-executor'
`
  const requested = ['codex']
  if (realClaudeSkip('claude-code') === undefined) requested.push('claude-code')
  if (options.opencode === true) requested.push('opencode')
  if (options.zcode === true) requested.push('zcode')
  return requested.filter(id => smokeCliSkip(id) === undefined).map(id =>
    `    - id: orkest-executor-${id}\n      name: '@qiaozhi/orkest-executor-${id}'\n`,
  ).join('')
}


/** F033 FR-012：收到 SIGTERM 后应在 8 秒内退出。 */
export const HALT_BUDGET_MS = 8000

/** 用例补丁（行、行配置、临时存储根）；导出给组合契约测试（F036 T010）。 */
export function patchOf(root: string, options: StartOptions): string {
  return withoutBundleRows(rawPatchOf(root, options), rowsOfBundles(options.bundles ?? []))
}

/**
 * 去掉 `insert` 列表里已由 bundle 层提供的行（`- id: x` 与其缩进更深的后续行）。被去掉的行带了 `config:` 即报错（F013-CODE-008）：
 * 行配置会跟着行一起丢掉，用例的前提静默不成立——bundle 层的行配置要写进用户层。
 */
function withoutBundleRows(patch: string, skip: ReadonlySet<string>): string {
  if (skip.size === 0) return patch
  const out: string[] = []
  let dropping: string | undefined
  for (const line of patch.split('\n')) {
    const m = /^ {4}- id: (\S+)$/u.exec(line)
    if (m !== null) dropping = skip.has(m[1] as string) ? m[1] : undefined
    else if (!/^ {6}/u.test(line)) dropping = undefined
    if (dropping !== undefined && /^ {6}config:/u.test(line)) {
      throw new Error(`startDsh：${dropping} 已由 bundle 层装入，--patch 里的这一行连同它的行配置都会被去掉——这份配置要写进用户层，或不把它的 bundle 放进 bundles`)
    }
    if (dropping === undefined) out.push(line)
  }
  return out.join('\n')
}

/** 用户层 YAML 里去掉 id 以 `orkest-` 开头的顶层项与空数组字面量 `[]`（其余行、注释原样）。 */
export function withoutOrkestItems(text: string): string {
  return withoutTopItems(text, id => id.startsWith('orkest-'))
}

/** 用户层 YAML 里去掉 id 满足 `drop` 的顶层项与空数组字面量 `[]`（其余行、注释原样）。 */
export function withoutTopItems(text: string, drop: (id: string) => boolean): string {
  const out: string[] = []
  let skipping = false
  for (const line of text.split('\n')) {
    if (line.startsWith('- ')) {
      const m = /^- id:\s*(\S+)/u.exec(line)
      skipping = m !== null && drop(m[1] as string)
    }
    else if (line !== '' && !line.startsWith(' ') && !line.startsWith('#')) skipping = false
    if (!skipping && line.trim() !== '[]') out.push(line) // dsh 的空模板写的是 `[]`：后面要追加列表项，去掉它
  }
  const body = out.join('\n').replace(/\n+$/u, '')
  return body === '' ? '' : `${body}\n`
}

function coreServiceRow(root: string, carrier: string, defaults: StartOptions['taskDefaults']): string {
  return `- id: orkest-core-service
  config:
    workspace: ${JSON.stringify(join(root, 'workspace'))}
${defaults ? `    tasks: { showKey: ${String(defaults.showKey)} }\n    approval: { defaultTier: ${defaults.defaultTier} }\n` : ''}${carrier}`
}

function rawPatchOf(root: string, options: StartOptions): string {
  const storageRoots = `- id: storage-json
  config:
    root: ${JSON.stringify(join(root, 'storages'))}
- id: session-persistence-jsonl
  config:
    root: ${JSON.stringify(join(root, 'sessions'))}
`
  // F033 FR-011：实例锁跟数据根走。缺省在 profile 目录下，所有用例共用一个 e2e profile，并行的用例会互相判为「另一个实例」。
  const lock = `    lockPath: ${JSON.stringify(join(root, 'orkest.lock'))}\n`
  const carrier = options.coordinatorCarrier === undefined ? '' : `    coordinator:\n      defaultCarrier: ${JSON.stringify(options.coordinatorCarrier)}\n`
  // F041（design §2.4）：执行器共享层与 dsh 原生成员执行器是 Core bundle 的行，这里不再插；共享层的行配置写成对已有行的覆盖。
  // dsh 原生成员执行器缺省停用（design §8 开发中修订）：dsh ACP 总会广告内置的 deepseek-official 路由、本入口又给了占位
  // DEEPSEEK_API_KEY，不停用就会出现「可用」的原生成员、e2e 有调用真实模型的风险；测「可用」态的用例显式 `dshNative: true`。
  const shared = options.executorSharedConfig === undefined ? '' : `- id: orkest-executor-shared\n  config: ${JSON.stringify(options.executorSharedConfig)}\n`
  const native = options.dshNative === true ? '' : '- id: orkest-executor-dsh-native\n  disabled: true\n'
  // BUG-20261115001：dsh 首启在「文档」目录下建默认工作区（Linux 取 `xdg-user-dir DOCUMENTS`）。不给覆盖时，没配 XDG 文档目录的机器上
  // 一切需要默认工作区的用例都报「system Documents directory is unavailable」，配了的机器则把默认工作区建进用户真实的 ~/Documents。
  // 一律指到本用例的隔离根下（同日用入口 BUG-20261012002 的覆盖，只是不看宿主）。
  const documents = `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(join(root, 'documents'))}\n`
  return `# 由 e2e/support/dsh.ts 按用例生成：Core row（含执行器共享层、dsh 原生成员执行器）来自 profile 的 bundle 层（@qiaozhi/orkest-core），
# 这里只补替身执行器、行配置与临时存储根（F035 T017、F041）。
${shared}${native}- insert:
${executorRows(options)}${(options.extraRows ?? []).map(r => `    - id: ${r.id}\n      name: '${r.name}'\n${r.inject === undefined ? '' : `      inject: [${r.inject.join(', ')}]\n`}`).join('')}${options.evidence === true ? `    - id: orkest-evidence
      name: '@qiaozhi/orkest-evidence'
` : ''}${options.capabilityFixture === true ? `    - id: orkest-e2e-fake-evidence
      name: '@qiaozhi/orkest-evidence'
` : ''}${options.artifact === true ? `    - id: orkest-artifact
      name: '@qiaozhi/orkest-artifact'
` : ''}${options.notify === true ? `    - id: orkest-notify
      name: '@qiaozhi/orkest-notify'
${options.notifyConfig === undefined ? '' : `      config: ${JSON.stringify(options.notifyConfig)}\n`}` : ''}${options.coreConfigInUserLayer === true ? '' : coreServiceRow(root, carrier, options.taskDefaults)}- id: orkest-core-storage
  config:
${lock}${storageRoots}${documents}${(options.disabledRows ?? []).map(id => `- id: ${id}\n  disabled: true\n`).join('')}${options.remoteHost === undefined ? '' : `- id: ds-harness-remote\n  config: ${JSON.stringify(options.remoteHost.config)}\n`}`
}

export interface Dsh {
  /** 带 token 的 Web 地址（只在内存里用，不写进证据）。 */
  readonly url: string
  readonly root: string
  /** F013 T103：本实例用的 profile 目录（`<DSH_HOME>/profiles/<名字>`；插件面板写的用户层 `cordis.patch.yml` 在这里）。 */
  readonly profileDir: string
  log(): string
  /** 让某个替身执行器在下一次探测时离线（`undefined` = 恢复在线）。 */
  setOffline(executorId: string, reason: string | undefined): Promise<void>
  /** F033：让某个替身执行器在下一次探测时读不到模型目录（`undefined` = 恢复）。 */
  setCatalogUnknown(executorId: string, reason: string | undefined): Promise<void>
  /** F040：替身的「重新读取深度」失败（原因原样给界面）；`undefined` 撤销。 */
  setEffortsRefreshFailure(executorId: string, reason: string | undefined): Promise<void>
  /** 替身按 `resumeSessionId` 续接（接管）时抛错；`undefined` 撤销。重启后造「状态未知」用。 */
  setResumeFailure(executorId: string, reason: string | undefined): Promise<void>
  /** F009：改 Evidence 替身的行为（mode 在下次装载时生效，failures 运行中 200ms 内生效）。 */
  setCapability(capability: { mode?: 'register' | 'mismatch' | 'none'; failures?: Record<string, string> }): Promise<void>
  /** F009：下次重启是否挂 Evidence 替身的 row（模拟卸载 / 安装）。 */
  setCapabilityFixture(enabled: boolean): Promise<void>
  /** F015：下次重启时停用这些行（空数组 = 全部恢复；模拟卸载 / 重装插件）。 */
  setRowsDisabled(ids: readonly string[]): Promise<void>
  /** BUG-20261012001：下次重启是否预期 core-service 停在 pending（见 {@link StartOptions.corePending}）。 */
  setCorePending(pending: boolean): void
  /** F015 T025：下次重启是否挂 Artifact 插件的 row（模拟卸载 / 重装；数据目录不动）。 */
  setArtifact(enabled: boolean): Promise<void>
  /** F016 T033：下次重启是否挂 Evidence 插件的 row（模拟卸载 / 重装；数据目录不动）。 */
  setEvidence(enabled: boolean): Promise<void>
  /** F020 T018：下次重启是否挂通知插件的 row（模拟卸载 / 安装；数据目录不动）。 */
  setNotify(enabled: boolean): Promise<void>
  /** F020 T104：下次重启时通知插件行的配置（`undefined` = 插件缺省）。 */
  setNotifyConfig(config: Readonly<Record<string, unknown>> | undefined): Promise<void>
  /** 停掉进程、保留数据目录，再起一个（重启恢复用）；`whileStopped` 在两次进程之间执行（改盘上数据用）。 */
  /** `samePort`（F036）：沿用原端口——开着的页面只会重连原地址，测「页面开着重启」要用它。 */
  restart(whileStopped?: () => Promise<void>, options?: { readonly samePort?: boolean }): Promise<void>
  stop(): Promise<void>
  /**
   * 重叠重启（BUG-20261005001）：先冻住旧进程（SIGSTOP，它持有的会话锁不放），起新实例；`holdMs` 后再让旧进程退出。
   * 模拟「旧实例退出慢于新实例启动」。
   */
  restartOverlapped(holdMs: number): Promise<void>
  /** 同一组 patch 的 `--dump-config` 输出（组合后的 profile 树）。 */
  dumpConfig(): string
  /** F014：合并替身执行器控制文件的键（值为 `undefined` 即删键），下一次探测 / 拉起即生效。 */
  setControl(patch: Readonly<Record<string, unknown>>): Promise<void>
  /** F014：替身执行器记下的事件（拉起、续派、回收；见 `fake-executor` 的 `fakeEvent`）。 */
  fakeEvents(): readonly FakeEvent[]
}

/** F014：替身执行器事件日志的一行。 */
export interface FakeEvent {
  readonly at: number
  readonly ev: 'open' | 'continue' | 'sealed' | 'recycle-start' | 'recycle-refused' | 'recycle-end'
  readonly executorId: string
  readonly sessionId?: string
  readonly resume?: string
  /** 拉起后同一 CLI 会话活着的进程数。 */
  readonly live?: number
  readonly prompt?: string
  readonly pid?: number
}

/**
 * 隔离的 `DSH_HOME` 是全新的：dsh 首次打开页面弹「预览版说明」模态框（`ui-settings-general.welcomeNoticeVersion`），挡住全部点击
 * （API key 引导由 {@link PLACEHOLDER_PROVIDER} 免掉）。确认由 dsh 持久化在 home 级设置里（版本随 dsh 变），所以不预置，而是每个 home 首次
 * 启动后用无头浏览器点一次「继续」；home 下留标记文件，之后不再打开浏览器。日用 home 早已确认过，弹框等不到即结束。
 *
 * - 按钮文案随浏览器语言变（`Continue` / `继续`）：确认页固定 `en-US`，并两种名字都认——此前只认 `Continue`，在中文系统
 *   （LANG=zh_CN）上静默找不到、仍写下标记，之后每条用例都被弹框挡住、逐条等满 30 s 超时（BUG-20261122002）。
 * - 点完（或本就没有）后再确认页面上没有可见的对话框，才写标记；仍被挡住即判本 home 的 e2e 环境不可用、写 {@link envBrokenMarker}
 *   并抛错——之后同一 home 的 `startDsh` 立刻失败，不再逐条超时（失败早停）。
 */
async function acknowledgeWelcome(url: string, profile: string): Promise<void> {
  const marker = join(DSH_HOME, `.orkest-e2e-welcome-${profile}`)
  if (existsSync(marker)) return
  const { chromium } = await import('playwright')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ locale: 'en-US' })
    await page.goto(url)
    try {
      await dismissPreviewNotice(page)
    } catch (error) {
      const reason = error instanceof Error ? error.message.split('\n')[0] : '预览版说明确认失败'
      writeFileSync(envBrokenMarker(), `${reason}\n`)
      throw new Error(`e2e 环境不可用（${reason}）`, { cause: error })
    }
    await page.waitForTimeout(500)
    const blocking = await page.getByRole('dialog').filter({ visible: true }).allInnerTexts()
    if (blocking.length > 0) {
      const reason = `首次启动后仍有对话框挡住页面：${blocking.map(t => t.replace(/\s+/g, ' ').slice(0, 80)).join(' | ')}`
      writeFileSync(envBrokenMarker(), `${reason}\n`)
      throw new Error(`e2e 环境不可用（${reason}）`)
    }
  } finally {
    await browser.close()
  }
  writeFileSync(marker, `${new Date().toISOString()}\n`)
}

/** 本 home 的 e2e 环境被判不可用时写的标记（内容为原因）；存在即 `startDsh` 立刻失败。 */
function envBrokenMarker(): string {
  return join(DSH_HOME, '.orkest-e2e-env-broken')
}

/** 失败早停：本 home 已判环境不可用时，不再拉起 dsh、不再逐条等超时。 */
function assertEnvUsable(): void {
  const file = envBrokenMarker()
  if (existsSync(file)) throw new Error(`e2e 环境不可用，跳过启动（${readFileSync(file, 'utf8').trim()}）；排除原因后删掉 ${file} 再跑`)
}

/**
 * F041：把脚本化 provider 的假 key 写进隔离 home 的 `.credentials.yaml`（`version: 1` + `refs`；已有同名项就不动，别的内容原样）。
 * 没有显式 `DSH_HOME` 时拒绝——日用 home 的凭据文件一律不碰。
 */
function writeFakeCredentials(refs: Readonly<Record<string, string>>): void {
  if (process.env.DSH_HOME === undefined) throw new Error('startDsh：原生成员的假凭据只写进隔离 DSH_HOME，请设 DSH_HOME=$(mktemp -d)')
  const file = join(DSH_HOME, '.credentials.yaml')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : 'version: 1\nrefs:\n'
  const lines = text.replace(/\n+$/u, '').split('\n')
  // dsh 首启会建这个文件（只有 records 段）：没有 refs 段就在末尾补一个。
  if (!lines.some(l => /^refs:\s*$/u.test(l))) lines.push('refs:')
  const missing = Object.entries(refs).filter(([name]) => !lines.some(l => new RegExp(`^\\s+${name}:`, 'u').test(l)))
  if (missing.length === 0) return
  const at = lines.findIndex(l => /^refs:\s*$/u.test(l)) + 1
  lines.splice(at, 0, ...missing.map(([name, value]) => `  ${name}: ${JSON.stringify(value)}`))
  writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 })
}

export async function startDsh(options: StartOptions = {}): Promise<Dsh> {
  assertEnvUsable()
  assertDshVersion(DSH_BIN)
  if (options.evidence === true && options.capabilityFixture === true) throw new Error('evidence 与 capabilityFixture 互斥（同名包）')
  const base = options.evidence === true ? E2E_EVIDENCE_PROFILE : E2E_PROFILE
  const keep = [...(options.bundles ?? [])].sort()
  const bundled = keep.length === 0 ? base : `${base}-b-${createHash('sha256').update(keep.join(',')).digest('hex').slice(0, 8)}`
  if (options.dshNative === true && options.nativeRoute === undefined) throw new Error('startDsh：dshNative 须给 nativeRoute（脚本化 provider 或显式的真实 provider 路由）')
  const userLayered = options.coreConfigInUserLayer === true ? `${bundled}-u` : bundled
  const nativeLayered = options.dshNative === true ? `${userLayered}-n` : userLayered
  const profile = options.remoteHost === undefined ? nativeLayered : `${nativeLayered}-r`
  ensureProfile(profile, keep, [...(options.extraPlugins ?? []), ...(options.remoteHost === undefined ? [] : [options.remoteHost.pluginDir])])
  const route = options.nativeRoute
  if (route !== undefined) {
    // F041：路由写进所属 profile 的用户层（成员同步的是所属 profile 自己的生效配置，不含本入口的 --patch）。
    const userLayer = join(DSH_HOME, 'profiles', profile, 'cordis.patch.yml')
    const kept = existsSync(userLayer) ? withoutTopItems(readFileSync(userLayer, 'utf8'), id => route.ids.includes(id)) : ''
    await writeFile(userLayer, `${kept}${kept === '' || kept.endsWith('\n') ? '' : '\n'}${route.yaml}`)
    if (route.credentials !== undefined) writeFakeCredentials(route.credentials)
  }
  const root = await mkdtemp(join(tmpdir(), 'orkest-e2e-'))
  await mkdir(join(root, 'workspace'), { recursive: true })
  if (options.coreConfigInUserLayer === true) {
    const carrier = options.coordinatorCarrier === undefined ? '' : `    coordinator:\n      defaultCarrier: ${JSON.stringify(options.coordinatorCarrier)}\n`
    const userLayer = join(DSH_HOME, 'profiles', profile, 'cordis.patch.yml')
    // 只重置 Orkest 的行（上一个用例经设置写进去的值不漏过来）；dsh 自己的行原样保留——首启提示的确认
    // （ui-settings-general 的 welcomeNoticeVersion）就记在这里，冲掉它弹框会再出现、挡住全部点击。
    const kept = existsSync(userLayer) ? withoutOrkestItems(readFileSync(userLayer, 'utf8')) : ''
    await writeFile(userLayer, `${kept}${kept === '' || kept.endsWith('\n') ? '' : '\n'}${coreServiceRow(root, carrier, options.taskDefaults)}`)
  }
  const patch = join(root, 'e2e.patch.yml')
  const control = join(root, 'control.json')
  await writeFile(patch, patchOf(root, options))
  const patchArgs = patchArgsOf(patch)
  const offline: Record<string, string> = {}
  let capability: { mode?: 'register' | 'mismatch' | 'none'; failures?: Record<string, string> } = {}
  const catalogUnknown: Record<string, string> = {}
  const resumeFails: Record<string, string> = {}
  const effortsRefreshFails: Record<string, string> = {}
  let extraControl: Record<string, unknown> = { ...options.control }
  const writeControl = (): Promise<void> => writeFile(control, JSON.stringify({ offline, resumeFails, capability, catalogUnknown, effortsRefreshFails, ...(options.bulkModels === undefined ? {} : { bulkModels: options.bulkModels }), ...(options.textBlock === undefined ? {} : { textBlock: options.textBlock }), ...extraControl }))
  let current: StartOptions = options
  await writeControl()
  let child: ChildProcess | undefined
  let output = ''
  let url = ''

  let port = 0
  const bootOnPort = async (nextPort: number): Promise<void> => {
    port = nextPort
    const trusted = (options.trustedHostNames ?? []).flatMap(name => ['--trusted-host', `${name}:${String(port)}`])
    const proc = spawn(process.execPath, [DSH_BIN, '--profile', profile, ...patchArgs, '--no-open', '--port', String(port), ...trusted], {
      // 不设 NO_PROXY：真实 CLI 要经本机代理出网（设了会让 codex 的额度查询超时、连带丢掉模型目录）。
      env: { ...process.env, ...PLACEHOLDER_PROVIDER, ORKEST_E2E_CONTROL: control, ...options.nativeRoute?.env, ...options.processEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child = proc
    const from = output.length
    url = await new Promise<string>((resolve, reject) => {
      // 超时要连进程一起收掉：留着它，测试进程会一直挂在子进程的管道上退不出去。
      const limit = current.bootTimeoutMs ?? 60_000
      const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error(`dsh ${limit / 1000}s 内没有就绪（Web 地址 + core-service ready）：\n${output.slice(-3000)}`)) }, limit)
      const onData = (chunk: Buffer): void => {
        output += chunk.toString()
        // 只看本次启动的输出：重启时累计日志里还留着上一个进程的地址与就绪行。
        // F033 FR-010：Remote 激活即注册、Core 在宿主就绪后才启动，`activated` 之后接口仍是 not_ready——等 `ready`。
        const mine = output.slice(from)
        const m = /dsh web: (http:\/\/\S+)/.exec(mine)
        if (m !== null && current.corePending === true && /orkest-core-service \(@qiaozhi\/orkest-core-service\): pending/.test(mine)) {
          clearTimeout(timer)
          resolve(m[1] as string)
          return
        }
        if (m !== null && /\[orkest\] core-service ready/.test(mine)) {
          clearTimeout(timer)
          // F036 T010（F036-DOC-017）：每次启动都由真实 loader 证明门控生效——Web 监听之前记「启动门控已打开（等 <n>ms）」，
          // 不是直接放行或超时放行（用例的补丁总带执行器共享层，Core bundle 总带锁服务）。
          const gate = /\[orkest\] 启动门控已打开（等 \d+ms）/.exec(mine)
          if (gate === null || gate.index > m.index) {
            proc.kill('SIGKILL')
            reject(new Error(`启动门控没有在 Web 监听之前打开（F036）：\n${mine.split('\n').filter(l => l.includes('启动门控') || l.includes('dsh web:')).join('\n').replace(/token=\S+/g, 'token=…')}`))
            return
          }
          resolve(m[1] as string)
        }
      }
      proc.stdout?.on('data', onData)
      proc.stderr?.on('data', onData)
      proc.once('close', code => { clearTimeout(timer); reject(new Error(`dsh 提前退出（${code}）：\n${output.slice(from).slice(-3000)}`)) })
    })
  }
  // 随机端口重启也有释放占位到 dsh 监听之间的竞争。页面重连用例必须沿用原端口。
  const boot = (reuse = false): Promise<void> => reuse ? bootOnPort(port) : bootOnFreePort(bootOnPort)

  /**
   * 停进程：SIGTERM 后 {@link HALT_BUDGET_MS} 内必须自己退出（F033 FR-012）。需要 SIGKILL 兜底即判失败——
   * 照样 SIGKILL 收掉（不留进程），但抛错让用例变红，不再静默掩盖「收到信号不退出」。
   */
  const halt = async (): Promise<void> => {
    const proc = child
    child = undefined
    if (proc === undefined || proc.exitCode !== null || proc.signalCode !== null) return
    const killed = await new Promise<boolean>(resolve => {
      const kill = setTimeout(() => { proc.kill('SIGKILL'); resolve(true) }, HALT_BUDGET_MS)
      proc.once('exit', () => { clearTimeout(kill); resolve(false) })
      proc.kill('SIGTERM')
    })
    if (killed) {
      await new Promise<void>(resolve => { if (proc.exitCode !== null || proc.signalCode !== null) resolve(); else proc.once('exit', () => { resolve() }) })
      throw new Error(`dsh 收到 SIGTERM 后 ${HALT_BUDGET_MS / 1000} 秒内没有退出，已 SIGKILL 兜底（F033 FR-012）：\n${output.slice(-2000)}`)
    }
  }

  await boot()
  try {
    await acknowledgeWelcome(url, profile)
  } catch (error) {
    // 已拉起的 dsh 要一并停掉：调用方拿不到句柄、after 钩子停不了它，残留子进程会把测试进程挂住（整条冒烟链停住）。
    await halt().catch(() => { child?.kill('SIGKILL') })
    throw error
  }
  return {
    get url() { return url },
    root,
    profileDir: join(DSH_HOME, 'profiles', profile),
    log: () => output.replace(/token=[^&\s]+/g, 'token=<REDACTED>'),
    async setResumeFailure(executorId, reason) {
      if (reason === undefined) delete resumeFails[executorId]
      else resumeFails[executorId] = reason
      await writeControl()
    },
    async setOffline(executorId, reason) {
      if (reason === undefined) delete offline[executorId]
      else offline[executorId] = reason
      await writeControl()
    },
    async setEffortsRefreshFailure(executorId, reason) {
      if (reason === undefined) delete effortsRefreshFails[executorId]
      else effortsRefreshFails[executorId] = reason
      await writeControl()
    },
    async setCatalogUnknown(executorId, reason) {
      if (reason === undefined) delete catalogUnknown[executorId]
      else catalogUnknown[executorId] = reason
      await writeControl()
    },
    async setCapability(next) { capability = next; await writeControl() },
    async setCapabilityFixture(enabled) { current = { ...current, capabilityFixture: enabled }; await writeFile(patch, patchOf(root, current)) },
    async setRowsDisabled(ids) { current = { ...current, disabledRows: [...ids] }; await writeFile(patch, patchOf(root, current)) },
    setCorePending(pending) { current = { ...current, corePending: pending } },
    async setArtifact(enabled) { current = { ...current, artifact: enabled }; await writeFile(patch, patchOf(root, current)) },
    async setEvidence(enabled) { current = { ...current, evidence: enabled }; await writeFile(patch, patchOf(root, current)) },
    async setNotify(enabled) { current = { ...current, notify: enabled }; await writeFile(patch, patchOf(root, current)) },
    async setNotifyConfig(config) {
      const { notifyConfig: _drop, ...rest } = current
      current = config === undefined ? rest : { ...rest, notifyConfig: config }
      await writeFile(patch, patchOf(root, current))
    },
    async restart(whileStopped, restartOptions) { await halt(); await whileStopped?.(); await boot(restartOptions?.samePort === true) },
    async restartOverlapped(holdMs) {
      const old = child
      old?.kill('SIGSTOP')
      const booting = boot()
      await new Promise(resolve => { setTimeout(resolve, holdMs) })
      if (old !== undefined && old.exitCode === null) {
        await new Promise<void>(resolve => {
          const kill = setTimeout(() => { old.kill('SIGKILL') }, 10_000)
          old.once('exit', () => { clearTimeout(kill); resolve() })
          old.kill('SIGCONT')
          old.kill('SIGTERM')
        })
      }
      await booting
    },
    async setControl(patch) { extraControl = { ...extraControl, ...patch }; await writeControl() },
    fakeEvents() {
      if (!existsSync(`${control}.events`)) return []
      return readFileSync(`${control}.events`, 'utf8').split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as FakeEvent)
    },
    async stop() {
      await halt()
      // BUG-20261122005：排查偶发失败时保留本实例的数据根（派工记录、会话日志），路径打进输出。
      if (process.env.ORKEST_E2E_KEEP_ROOT === '1') console.log(`[e2e-diag] 保留数据根 ${root}`)
      else await rm(root, { recursive: true, force: true })
    },
    dumpConfig: () => execFileSync(process.execPath, [DSH_BIN, '--profile', profile, ...patchArgs, '--dump-config'], {
      env: { ...process.env, NO_PROXY: '*', no_proxy: '*' }, encoding: 'utf8',
    }),
  }
}
