/**
 * Upstream contract test for the LOCKED dsh version (root `package.json`
 * `orkest.dsh.version`). It reads the extension-point declarations out of the
 * installed `@deepseek-ai/*` packages and fails when one is missing or renamed.
 *
 * Every assertion below was written against the installed artifacts, not the
 * dsh source mirror: the declarations are the host contract this package
 * consumes at runtime.
 *
 * F052 T023：0.2.2 的客户端产物不再保留空白与双引号（`tsdown.client.ts:808` 的 `minify:{compress:false,mangle:false}`，
 * 字符串改用反引号）。读 `client.js` 的断言一律先 {@link compact}、字符串字面量用 {@link lit}（双引号或反引号，内容逐字）。
 * `DSH_CONTRACT_SRC=<dsh 源码检出>` 时改读该检出里同名包的构建产物——用来对 0.2.1 / 0.2.2 两份产物各跑一次，核对改写后的断言
 * 两边都成立；缺省读已装的钉住版本（verify 跑的就是这一份）。
 * @module @qiaozhi/orkest-core-ui/tests/upstream-contract
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
/** 钉住的 dsh 版本（根 `package.json` 的 `orkest.dsh.version`）。 */
const PINNED = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { orkest: { dsh: { version: string } } }).orkest.dsh.version

/** `DSH_CONTRACT_SRC` 检出里的包目录（包名 → 目录；只扫 `packages/<组>/<包>` 两层）。 */
const checkoutDirs = ((src: string | undefined): Map<string, string> | undefined => {
  if (src === undefined) return undefined
  const dirs = new Map<string, string>()
  for (const group of readdirSync(join(src, 'packages'), { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    for (const pkg of readdirSync(join(src, 'packages', group.name), { withFileTypes: true })) {
      const manifest = join(src, 'packages', group.name, pkg.name, 'package.json')
      if (pkg.isDirectory() && existsSync(manifest)) dirs.set((JSON.parse(readFileSync(manifest, 'utf8')) as { name: string }).name, dirname(manifest))
    }
  }
  return dirs
})(process.env.DSH_CONTRACT_SRC)

/** 包目录：缺省是已装的那份；设了 `DSH_CONTRACT_SRC` 则是检出里的同名包。 */
const packageDir = (pkg: string): string => {
  if (checkoutDirs === undefined) return dirname(require.resolve(`${pkg}/package.json`))
  const dir = checkoutDirs.get(pkg)
  if (dir === undefined) throw new Error(`DSH_CONTRACT_SRC 里没有 ${pkg}`)
  return dir
}

/** Read one file from an installed package by its package name. */
const readPackage = (pkg: string, ...segments: string[]): string => readFileSync(join(packageDir(pkg), ...segments), 'utf8')

/**
 * F052-CODE-013：包入口经 Node 自己的 `exports` 解析（在包目录里自引用包名：`createRequire(<包>/package.json).resolve(<包名>)`），
 * 不写死 `lib/index.js`——上游改入口时这里跟着变或当场报错，不静默读到旧文件。缺省是已装的那份，`DSH_CONTRACT_SRC` 时是检出里的。
 */
const entryOf = (pkg: string): string => createRequire(join(packageDir(pkg), 'package.json')).resolve(pkg)

/**
 * F052-CODE-013：去空白产物里某个 `<名>=class…{…}` 的类体（去空白后 `var X = class` 变成 `varX=class`，前面认 var / let / const 或非标识符字符）（花括号配平；产物里没有不配对的花括号字面量）。找不到即抛，
 * 让断言只在该类里匹配、不放宽到全文件。
 */
const classBodyOf = (compacted: string, name: string): string => {
  const at = compacted.search(new RegExp(`(?<=^|[^\\w$]|var|let|const)${name}=class(?=extends|\\{)`, 'u'))
  if (at < 0) throw new Error(`产物里找不到 ${name}=class`)
  const open = compacted.indexOf('{', at)
  let depth = 0
  for (let i = open; i < compacted.length; i++) {
    if (compacted[i] === '{') depth++
    else if (compacted[i] === '}' && --depth === 0) return compacted.slice(open, i + 1)
  }
  throw new Error(`${name} 的类体花括号不配平`)
}

/** Collapse all whitespace so declaration formatting cannot weaken a match. */
const compact = (source: string): string => source.replace(/\s+/gu, '')

/** 正则里的一个 JS 字符串字面量：双引号或反引号（0.2.1 产物用前者、0.2.2 用后者），内容逐字、不放宽。 */
const lit = (text: string): string => {
  const body = text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return `(?:"${body}"|\`${body}\`)`
}

const layoutIndex = readPackage('@deepseek-ai/dsh-client-ui-layout', 'lib/types/client/index.d.ts')
const layoutService = readPackage('@deepseek-ai/dsh-client-ui-layout', 'lib/types/client/service.d.ts')
const layoutClient = readPackage('@deepseek-ai/dsh-client-ui-layout', 'lib/client.js')
const sidebarContract = readPackage('@deepseek-ai/dsh-client-ui-sidebar', 'lib/types/client/contract/slots.d.ts')
const agentTypes = readPackage('@deepseek-ai/dsh-agent', 'lib/types/types.d.ts')
const agentIndex = readPackage('@deepseek-ai/dsh-agent', 'lib/types/index.d.ts')

test('upstream: dsh version under test matches the pinned orkest.dsh.version', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
    readonly orkest?: { readonly dsh?: { readonly version?: string } }
  }
  const installed = JSON.parse(
    readPackage('@deepseek-ai/dsh-client-ui-layout', 'package.json'),
  ) as { readonly version?: string }
  assert.equal(installed.version, manifest.orkest?.dsh?.version)
})

test('upstream: ui-layout declares the sidebar single/root occupant contract', () => {
  assert.match(
    compact(layoutIndex),
    /'sidebar':\{kind:'single';scope:'root';owner:SidebarOwnerProps;\}/u,
    'the sidebar slot must stay a single/root slot owned by SidebarOwnerProps',
  )
  assert.match(
    layoutIndex,
    /interface SidebarOwnerProps \{[\s\S]*?collapsed: boolean;[\s\S]*?width: number;/u,
    'SidebarOwnerProps must still carry collapsed + width',
  )
})

test('upstream: ui-layout keeps main keyed/root with conversation reserved', () => {
  assert.match(
    compact(layoutIndex),
    /'main':\{kind:'keyed';scope:'root';\}/u,
    'the main slot must stay a keyed/root slot',
  )
  assert.match(layoutIndex, /reserved `conversation`/u, 'the conversation key must stay reserved')
})

test('upstream: ctx.layout.selectPanel is declared and rejects unregistered keys', () => {
  assert.match(
    layoutService,
    /selectPanel\(panelId: MainPanelId \| null\): void/u,
    'ILayout.selectPanel must accept a MainPanelId or null',
  )
  assert.match(
    layoutService,
    /@throws if the selected main key is not registered/u,
    'selectPanel must still document the unregistered-key throw',
  )
  assert.match(
    layoutClient,
    /layout\.selectPanel: main panel/u,
    'the shipped client must still throw on an unregistered main panel',
  )
})

test('upstream: ui-sidebar 的座位声明与 Orkest 竖栏重声明 + 已登记放弃逐座集合相等（F033 T022 / F052 T023，静默失效 #4）', async () => {
  // 上游新增 / 改名 / 改 kind 任一座位即红：竖栏替换了 ui-sidebar（bundle 已停用它），漏声明的座位其注册者静默失效。
  const { ABANDONED_SIDEBAR_SEATS, SIDEBAR_CHILDREN } = await import('../src/client/install.ts')
  const source = compact(sidebarContract)
  // 0.2.2 起 `sidebar.panellist` 另由 Factory `sidebar.panel.icon` 的 children 再声明一次（同 kind / scope）：按「座位 kind/scope」去重再比集合。
  // 同一座位两处声明的 kind / scope 不同时去重后仍是两项，集合比对照样红。
  const upstream = [...new Set([...source.matchAll(/'(sidebar\.[a-z.]+)':\{kind:'(\w+)';scope:'(\w+)'/gu)].map(m => `${m[1]} ${m[2]}/${m[3]}`))].sort()
  const names = upstream.map(entry => entry.split(' ')[0])
  assert.equal(new Set(names).size, names.length, `同一座位不得有两种 kind / scope：${upstream.join(', ')}`)
  assert.ok(upstream.includes('sidebar.workspaces single/root'), `前提：读到了座位声明（#22 的 sidebar.workspaces 在内）：${upstream.join(', ')}`)
  const orkest = [
    ...Object.entries(SIDEBAR_CHILDREN).map(([seat, spec]) => `${seat} ${spec.kind}/${spec.scope}`),
    ...Object.entries(ABANDONED_SIDEBAR_SEATS).map(([seat, spec]) => `${seat} ${spec.kind}/${spec.scope}`),
  ].sort()
  assert.deepEqual(orkest, upstream, 'Orkest 竖栏重声明的座位 + 已登记放弃的座位须与上游声明集合逐座相等')
})

test('upstream: dsh exposes the Agent interface and ctx.agents.register', () => {
  assert.match(agentTypes, /export interface Agent \{/u, 'the Agent interface must stay exported')
  assert.match(agentIndex, /agents: AgentRegistry/u, 'ctx.agents must stay an AgentRegistry service')
  assert.match(
    agentIndex,
    /register\(agent: Agent\): ReturnType<Context\['effect'\]>/u,
    'AgentRegistry.register(agent: Agent) must stay the registration entry',
  )
})

// ------------------------------------------------ F009 T026：轨迹副栏依赖的上游形状
// 读已钉版本的 ui-conversation / ui-trajectory 产物（core-ui 只读开发依赖）：`conversation.content` Factory 在 0.1.6-alpha.2
// 引入；F033 T056 起客户端包统一锁同一版本，F035 起随钉住版本（`orkest.dsh.version`，F052 起 0.2.2-rc.5；此前的版本分叉见 ADR-0004 修订记录）。运行时宿主缺 Factory 时轨迹副栏给说明文字，不留空白。
const conversationPkg = JSON.parse(readPackage('@deepseek-ai/dsh-client-ui-conversation', 'package.json')) as { readonly version?: string }
const conversationSlots = readPackage('@deepseek-ai/dsh-client-ui-conversation', 'lib/types/client/contract/slots.d.ts')
const conversationClient = readPackage('@deepseek-ai/dsh-client-ui-conversation', 'lib/client.js')
const trajectoryClient = readPackage('@deepseek-ai/dsh-client-ui-trajectory', 'lib/client.js')

test(`upstream (F009 / F035 / F052): 轨迹契约读的是 ui-conversation ${PINNED}（钉住的 dsh 版本）`, () => {
  assert.equal(conversationPkg.version, PINNED)
})

test('upstream (F009): conversation.content 是 session-maybe 的 Component Factory，带 session 作用域的本地位置 views', () => {
  const src = compact(conversationSlots)
  assert.match(src, /'conversation\.content':\{scope:'session-maybe';props:ConversationContentInputProps;/u)
  assert.match(src, /'conversation\.content':\{[\s\S]*?slots:\{views:\{scope:'session';/u, 'Factory 的本地位置 views 仍在（视图经它固定）')
})

test('upstream (F009): conversation.session 的 owner 仍带可选的 view（轨迹视图经 view: trajectory 固定）', () => {
  assert.match(compact(conversationSlots), /'conversation\.session':\{kind:'single';scope:'session';owner:\{view\?:string;\};\}/u)
})

test('upstream (F009): Factory 的输入框座位仍以 [data-composer-seat] 标记（副栏内按它隐藏）', () => {
  assert.match(compact(conversationClient), new RegExp(`${lit('data-composer-seat')}:${lit('')}`, 'u'))
})

test('upstream (F009): ui-trajectory 以 id = trajectory 注册进 conversation.view', () => {
  assert.match(compact(trajectoryClient), new RegExp(`id:${lit('trajectory')}`, 'u'))
})

test('upstream (F009-CODE-001 / 007): keyed 条目崩溃退位后 entriesOfSlot 不再含它、entries 仍保留、subscribe 收到通知；重复上报不再通知 onEntryError', async () => {
  // 包入口经 exports 解析（F052-CODE-013，不写死 lib/index.js）；`DSH_CONTRACT_SRC` 时解析检出里的那份。
  const { SlotCore } = await import(pathToFileURL(entryOf('@deepseek-ai/dsh-client-ui-slots')).href) as unknown as { SlotCore: new () => {
    register(options: object, component: unknown): () => void
    entries(key: string): readonly { options: { key?: string } }[]
    entriesOfSlot(key: string): readonly { options: { key?: string } }[]
    subscribe(key: string, fn: () => void): () => void
    onEntryError(fn: (key: string, entry: unknown, error: unknown, info: { abdicated: boolean }) => void): () => void
    reportEntryError(key: string, entry: unknown, error: unknown, info: { abdicate: boolean }): void
  } }
  const core = new SlotCore()
  const Comp = () => null
  core.register({ name: 'root', children: { 'task.view': { kind: 'keyed', scope: 'root' } } }, Comp)
  const off = core.register({ name: 'task.view', key: 'acceptance' }, Comp)
  const entry = core.entries('task.view')[0]
  assert.equal(core.entriesOfSlot('task.view').length, 1)
  let changed = 0
  core.subscribe('task.view', () => { changed++ })
  const reports: boolean[] = []
  core.onEntryError((_k, _e, _err, info) => { reports.push(info.abdicated) })
  core.reportEntryError('task.view', entry, new Error('boom'), { abdicate: true })
  await new Promise<void>(r => { queueMicrotask(r) })
  assert.deepEqual([core.entries('task.view').length, core.entriesOfSlot('task.view').length], [1, 0], '退位：raw 保留、live 排除')
  assert.ok(changed > 0, '退位经 subscribe 通知（工作面据此重算页面事实）')
  core.reportEntryError('task.view', entry, new Error('boom again'), { abdicate: true })
  assert.deepEqual(reports, [true], '同一条目再次上报不再通知——所以「恢复」不能靠清页面标记后重渲染')
  off()
  await new Promise<void>(r => { queueMicrotask(r) })
  assert.deepEqual([core.entries('task.view').length, core.entriesOfSlot('task.view').length], [0, 0], '登记者撤销后 raw 也移除（在页卸载）')
})

// ---------------------------------------------------------------- F013 T025（FR-001）：设置页与插件面板的上游座位

const settingsSlots = compact(readPackage('@deepseek-ai/dsh-client-ui-settings', 'lib/types/client/contract/slots.d.ts'))
const configFormTypes = readPackage('@deepseek-ai/dsh-client-ui-settings', 'lib/types/client/config-form.d.ts')
const settingsClient = readPackage('@deepseek-ai/dsh-client-ui-settings', 'lib/client.js')
const pluginSlots = compact(readPackage('@deepseek-ai/dsh-client-ui-plugin-manager', 'lib/types/client/slot-contract.d.ts'))
const pluginIndex = compact(readPackage('@deepseek-ai/dsh-client-ui-plugin-manager', 'lib/types/client/index.d.ts'))

test('upstream (F013): settings.section 是 list/root，owner props 只有 close()', () => {
  assert.match(settingsSlots, /'settings\.section':\{kind:'list';scope:'root';owner:SettingsSectionOwnerProps;\}/u)
  assert.match(settingsSlots, /interfaceSettingsSectionOwnerProps\{(?:\/\*\*[^*]*\*\/)?close:\(\)=>void;\}/u)
})

test('upstream (F013): settings.general.item 是 list/root，owner props 为空（行自己画）', () => {
  assert.match(settingsSlots, /'settings\.general\.item':\{kind:'list';scope:'root';owner:SettingsGeneralItemOwnerProps;\}/u)
})

test('upstream (F013): plugins.row.config 是 keyed/root，owner props = { view: summary | page; form? }', () => {
  assert.match(pluginSlots, /'plugins\.row\.config':\{kind:'keyed';scope:'root';owner:PluginConfigViewProps;\}/u)
  assert.match(pluginSlots, /interfacePluginConfigViewProps\{(?:\/\*\*[^*]*\*\/)?readonlyview:'summary'\|'page';(?:\/\*\*[^*]*\*\/)?readonlyform\?:ConfigPageForm\|undefined;\}/u)
})

test('upstream (F013): pluginNavigation.openBundle(packageName) 由插件面板提供（「去启用 / 去配置」直达包）', () => {
  assert.match(pluginIndex, /pluginNavigation:\{[\s\S]*?openBundle\(packageName:string\):void;/u)
})

test('upstream (F013): configForms 有 get / describe / whileServed；describe() 返回描述镜像本身，镜像运行时带 load()（设置页写失败后重读）', () => {
  const src = compact(configFormTypes)
  assert.match(src, /get<T>\(entryId:string\):ConfigForm<T>;/u)
  assert.match(src, /describe\(\):SettingsDescribeFace;/u)
  assert.match(src, /whileServed\(namespaces:readonlystring\[\],register:\(served:ReadonlySet<string>\)=>\(\)=>void\):\(\)=>void;/u)
  // 0.2.2 的产物去掉了块末分号（`describe(){return this.mirror}`），分号可有可无；`load()` 是方法定义（前面不是标识符或 `.`）。
  // F052-CODE-013：只在各自的类体里匹配——describe 在 ConfigForms、load 在镜像类 SettingsDescribeMirror（不放宽到全文件任意对象字面量）。
  const client = compact(settingsClient)
  assert.match(classBodyOf(client, 'ConfigForms'), /(?<![\w$.])describe\(\)\{returnthis\.mirror;?\}/u)
  assert.match(classBodyOf(client, 'ConfigForms'), /this\.mirror=config\.mirror/u, 'describe() 返回的就是构造时注入的镜像')
  assert.match(classBodyOf(client, 'SettingsDescribeMirror'), /(?<![\w$.])load\(\)\{/u)
})

// F046 T008（NFR-003；design §4）：「在终端登录」消费的 dsh 客户端服务与字段。升级 dsh 时先红，免得预填静默失效（#52）。
const sidebarRightService = readPackage('@deepseek-ai/dsh-client-ui-sidebar-right', 'lib/types/client/service.d.ts')
const sidebarRightTabDomain = readPackage('@deepseek-ai/dsh-client-ui-sidebar-right', 'lib/types/client/tab-domain.d.ts')
const sidebarRightSlots = readPackage('@deepseek-ai/dsh-client-ui-sidebar-right', 'lib/types/client/contract/slots.d.ts')
const terminalIndex = readPackage('@deepseek-ai/dsh-api-terminal-controller', 'lib/types/client/index.d.ts')
const terminalModel = readPackage('@deepseek-ai/dsh-api-terminal-controller', 'lib/types/client/model.d.ts')
const sidebarTerminalClient = readPackage('@deepseek-ai/dsh-client-ui-sidebar-terminal', 'lib/client.js')
const workspaceNavigation = readPackage('@deepseek-ai/dsh-client-ui-workspace', 'lib/types/client/navigation.d.ts')
const workspaceControllerService = readPackage('@deepseek-ai/dsh-api-workspace-controller', 'lib/types/client/service.d.ts')

test('upstream (F046): 新增依赖的 dsh 包与钉住版本一致', () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { readonly orkest?: { readonly dsh?: { readonly version?: string } } }
  for (const pkg of ['@deepseek-ai/dsh-client-ui-sidebar-right', '@deepseek-ai/dsh-api-terminal-controller', '@deepseek-ai/dsh-client-ui-sidebar-terminal', '@deepseek-ai/dsh-client-ui-workspace', '@deepseek-ai/dsh-api-workspace-controller']) {
    assert.equal((JSON.parse(readPackage(pkg, 'package.json')) as { version?: string }).version, manifest.orkest?.dsh?.version, pkg)
  }
})

test('upstream (F046): sidebarRight 有 mounted / openTab / tabsIn / tabDomain.occurrence，导航快照带 address 与 params', () => {
  const s = compact(sidebarRightService)
  assert.match(s, /readonlymounted:ObservableSnapshot<SessionId\|undefined>;/u)
  assert.match(s, /openTab<KextendsString>\(kind:K,options\?:SidebarRightOpenTabOptions<K>\):void;/iu)
  assert.match(s, /tabsIn\(sessionId:SessionId\):readonlyTabRecord\[\];/u)
  assert.match(s, /readonlytabDomain:TabDomain;/u)
  assert.match(compact(sidebarRightTabDomain), /readonlynavigation:SnapshotStore<SidebarRightTabNavigation>;/u)
  assert.match(compact(sidebarRightTabDomain), /occurrence\(sessionId:SessionId,/u)
  const nav = compact(sidebarRightSlots.slice(sidebarRightSlots.indexOf('export interface SidebarRightTabNavigation')))
  assert.match(nav, /readonlyaddress:string;/u)
  assert.match(nav, /readonlyparams:SidebarRightNavigationParams;/u)
})

test('upstream (F046): webTerminals.view 签名、视图状态五个字段与 issue 取值（terminalLimit / missingTerminal）', () => {
  assert.match(compact(terminalIndex), /view\(sessionId:SessionId,key:string,contentId:string,terminalId\?:WebTerminalId,shellPath\?:string\):TerminalView;/u)
  const m = compact(terminalModel)
  assert.match(m, /exporttypeTerminalViewIssue='missingTerminal'\|'inputFull'\|'attachmentEnded'\|'invalidOutput'\|'terminalLimit';/u)
  const state = m.slice(m.indexOf('exportinterfaceTerminalViewState{'))
  assert.match(state, /readonlyphase:'idle'\|'loading'\|'creating'\|'connecting'\|'connected'\|'disconnected'\|'closing'\|'closed'\|'failed';/u)
  for (const field of [/readonlywritable:boolean;/u, /readonlyrender\?:TerminalRenderFrame\|undefined;/u, /readonlyissue\?:TerminalViewIssue\|undefined;/u]) assert.match(state, field)
  assert.match(m, /exportinterfaceTerminalRenderFrame\{readonlyrevision:number;readonlyframe:Extract<TerminalFrame,\{type:'snapshot'\|'output';\}>;\}/u)
  // 0.2.2 加了可选的 `typed?: boolean`（区分键盘输入与终端协议回复）；Orkest 只调 `write(data)`，两种签名都接受它——只认这两种写法。
  assert.match(m, /write\(data:string(?:,typed\?:boolean)?\):void;/u)
})

test('upstream (F046 / #52): ui-sidebar-terminal 的视图推导——key = tab.id、contentId = navigation.address、terminalId / shellPath 取自 params', () => {
  const c = compact(sidebarTerminalClient)
  assert.match(c, /consttarget=\(sessionId,key\)=>ctx\.sidebarRight\.tabDomain\.occurrence\(sessionId,\{id:key\}\)\.navigation\.getSnapshot\(\)\.params;/u)
  // 0.2.2 的产物去掉了块末分号：语句以 `;` 或块结束 `}` 收尾，两者等价。
  assert.match(c, new RegExp(`returnparams!==void0&&${lit('terminalId')}inparams\\?params\\.terminalId:void0;?\\}`, 'u'))
  assert.match(c, /constcontentId=ctx\.sidebarRight\.tabDomain\.occurrence\(sessionId,\{id:key\}\)\.navigation\.getSnapshot\(\)\.address;/u)
  assert.match(c, new RegExp(`returnctx\\.webTerminals\\.view\\(sessionId,key,contentId,terminalId\\(sessionId,key\\),params!==void0&&${lit('shellPath')}inparams\\?params\\.shellPath:void0\\);?\\}`, 'u'))
})

test('upstream (F046): uiWorkspace 的 listDirectory / createDirectory / connectWorkspace / openSession 与 workspaces 的 create / list', () => {
  const n = compact(workspaceNavigation)
  // 0.2.2 加了可选的 `options?: Pick<StartSessionOptions, 'agentPreset'>`；Orkest 只传 workspaceId，两种签名都接受——只认这两种写法。
  assert.match(n, /connectWorkspace\(workspaceId:WorkspaceId(?:,options\?:Pick<StartSessionOptions,'agentPreset'>)?\):Promise<SessionId>;/u)
  assert.match(n, /openSession\(target:SessionTarget\):void;/u)
  assert.match(n, /listDirectory\(path\?:string,signal\?:AbortSignal\):Promise<DirectoryListing>;/u)
  assert.match(n, /createDirectory\(path:string,name:string\):Promise<string>;/u)
  const w = compact(workspaceControllerService)
  assert.match(w, /readonlylist:WorkspaceSource;/u)
  assert.match(w, /create\(input:\{/u)
})

// F046-CODE-003：弹窗登录路径用到的终端视图成员（login-session.ts）——mount / acknowledge、info.state 取值、帧的 data / screen、close 签名。
const terminalTypes = readPackage('@deepseek-ai/dsh-api-terminal-controller', 'lib/types/types.d.ts')

test('upstream (F046-CODE-003): 终端视图 mount / acknowledge、TerminalViewState.info、WebTerminalInfo.state、TerminalFrame 的 data / screen、webTerminals.close 签名', () => {
  const m = compact(terminalModel)
  assert.match(m, /mount\(\):\(\)=>void;/u)
  assert.match(m, /acknowledge\(revision:number\):void;/u)
  assert.match(m.slice(m.indexOf('exportinterfaceTerminalViewState{')), /readonlyinfo\?:WebTerminalInfo\|undefined;/u)
  const t = compact(terminalTypes)
  assert.match(t.slice(t.indexOf('exportinterfaceWebTerminalInfo{')), /readonlystate:'running'\|'exited'\|'failed';/u)
  // 0.2.2 的 TerminalFrame 多了 `state` / `ack` 两种帧、snapshot 帧多了 `writable` / `inputWindow`。Orkest 只经视图的
  // `render.frame`（= `Extract<TerminalFrame, snapshot | output>`，上一条测试锁着）读 snapshot 的 `screen` 与 output 的 `data`：
  // 锁这两种帧的既有字段（snapshot 以原四个字段开头、output 逐字相等），新增的帧类型不经 render 到达 Orkest。
  const frame = t.slice(t.indexOf('exporttypeTerminalFrame='))
  assert.match(frame, /^exporttypeTerminalFrame=\{readonlytype:'snapshot';readonlysequence:number;readonlyscreen:string;readonlyinfo:WebTerminalInfo;/u)
  assert.match(frame, /\|\{readonlytype:'output';readonlysequence:number;readonlydata:string;\}/u)
  assert.match(compact(terminalIndex), /close\(sessionId:SessionId,key:string,contentId:string,terminalId\?:WebTerminalId\):void;/u)
})

// F052 T037（`FR-014`, `AC-011`；#52）：0.2.2 的 Persistent terminals（experimental `terminal-panel`）注册 `user_terminal_read`——
// 同一 dsh 会话里的 agent 能读该会话里 `control = user` 的终端画面。Orkest 的登录终端开在专用的主机终端会话里，读到的输出只在内存
// （#52）；这里锁两件事：① 装上的 dsh 组合（钉住版本、非 experimental 的已装包）里没有任何包注册这个工具，镜像里它只在
// `packages/experimental/` 下，且只列本会话、`control = user` 的终端（`terminals.list(agent.id)`）；② Orkest 自己除弹窗登录的
// 自建登录终端（`login-session.ts`）外不读终端帧的数据（`frame.data` / `frame.screen`），兜底路径只看 `render.frame.type`。
test('upstream (F052 T037 / #52): 已装的 dsh 组合不注册 user_terminal_read；镜像里它只在 experimental 的 terminal-panel、只列本会话 control = user 的终端', t => {
  const store = join(repoRoot, 'node_modules', '.pnpm')
  const pinned = readdirSync(store).filter(n => n.startsWith('@deepseek-ai+') && n.includes(`@${PINNED}`))
  assert.ok(pinned.length > 50, `前提：读到钉住版本的已装 dsh 包（${String(pinned.length)} 个）`)
  const hits: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) } else if (/\.(?:js|mjs|cjs)$/u.test(e.name) && readFileSync(p, 'utf8').includes('user_terminal_read')) hits.push(p)
    }
  }
  for (const n of pinned) {
    const scope = join(store, n, 'node_modules', '@deepseek-ai')
    for (const pkg of existsSync(scope) ? readdirSync(scope) : []) {
      const lib = join(scope, pkg, 'lib')
      if (existsSync(lib) && n.startsWith(`@deepseek-ai+${pkg}@`)) walk(lib)
    }
  }
  assert.deepEqual(hits, [], '钉住版本的已装 dsh 包里没有注册 user_terminal_read 的（它若进了非 experimental 包，#52 的口径要重核）')
  const mirror = process.env.DSH_MIRROR
  if (mirror === undefined || !existsSync(join(mirror, 'packages'))) { t.diagnostic('DSH_MIRROR 未设为 dsh 源码检出：跳过镜像里的位置与作用域核对'); return }
  const tools = join(mirror, 'packages', 'experimental', 'terminal-panel', 'src', 'tools.ts')
  assert.ok(existsSync(tools), 'user_terminal_read 在 experimental 的 terminal-panel 里')
  const src = compact(readFileSync(tools, 'utf8'))
  assert.match(src, /constuserTerminals=\(agent:Agent\):WebTerminalInfo\[\]=>terminals\.list\(agent\.id\)\.filter\(info=>info\.control===['"]user['"]\)/u, '只列本会话（agent.id）里 control = user 的终端')
})

test('F052 T037 / #52：Orkest 只在弹窗登录的自建登录终端里读终端帧的数据（frame.data / frame.screen），兜底路径与其它代码不读', () => {
  const root = new URL('../src/', import.meta.url)
  const readers: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/u.test(e.name) && /\.frame\.(?:data|screen)\b/u.test(readFileSync(p, 'utf8'))) readers.push(p.slice(fileURLToPath(root).length))
    }
  }
  walk(fileURLToPath(root))
  assert.deepEqual(readers, ['client/login-session.ts'])
  assert.match(readFileSync(new URL('../src/client/login-session.ts', import.meta.url), 'utf8'), /LOGIN_KEY_PREFIX = 'orkest-login:'/u, '读帧数据的只有自建的登录终端（key 前缀 orkest-login:）')
})
