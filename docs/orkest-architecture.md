# Orkest 架构

> 本文件描述模块、依赖方向、运行时边界与插件体系。产品判断见 `orkest-prd.md`，对象字段与关系见 `orkest-system-design.md`。关键取舍：Core/Capability 组合见 ADR-0006，布局见 ADR-0007，Coordinator 与派工见 ADR-0008，执行器与运行时见 ADR-0009。

## 1. 分层

```text
┌──────────────────────────────────────────────────────────┐
│ Optional Capabilities                                    │
│ Artifact / Evidence / Memory / Automation / Stats / ...  │
├──────────────────────────────────────────────────────────┤
│ Orkest Core                                             │
│ Task / Room / Dispatch / Coordinator / Projection        │
│ Executor & Runtime contracts                             │
├───────────────────────────────┬──────────────────────────┤
│ Executor adapters (plugins)   │ dsh host                 │
│ Codex / Claude Code / (ACP)   │ plugin runtime, app      │
│ dsh native agent (fallback)   │ frame, settings, storage,│
│                               │ session rendering        │
├───────────────────────────────┴──────────────────────────┤
│ Runtime runner (v0.1: local) → agent CLI on the machine  │
└──────────────────────────────────────────────────────────┘
```

职责固定为：

- dsh 提供宿主：插件运行时、应用框架、设置、存储、会话渲染组件和兜底 agent；
- 执行器适配器驱动本机 CLI，运行时描述执行位置；执行器会话是执行事实；
- Orkest Core 拥有跨 session 的工作、协作、派工与业务绑定；
- Capability 插件只贡献 facet、action、policy、output kind 或 projection；
- UI 只消费投影并调用 canonical action，不推断或旁路写业务状态。

## 2. 五条纪律

### 纪律一：Core 不复制执行事实

执行事实归执行器会话（CLI 会话或 dsh 原生 session）。Core 的 `ExecutionRef` 只引用执行器会话标识，并缓存必要的不可变业务快照，不成为第二套执行状态机。所有执行都必须归属到某个 Dispatch（ADR-0008）。

### 纪律二：产品不可拆不等于源码单包

Task、Room、Dispatch、Coordinator 和执行绑定在产品契约上共同构成 `@qiaozhi/orkest-core`。源码可以拆成多个普通依赖包，但只有 Core 组合包作为最小受支持 Orkest bundle 对外暴露。

### 纪律三：可选能力不得静态加载或直接写 Core

能力包与执行器之间只经 Cordis 服务、类型化事件和纯契约类型协作。禁止 value-import 其它插件的内部实现；optional dependency 不得在模块作用域静态加载。插件不得直接访问 Core repository/storage。

### 纪律四：任何进入 agent 上下文的内容先有来源

RoomMessage、Task 目标、OutputRef、Evidence、Skill 和插件 context source 在进入 agent 请求前必须已有持久 identity、来源事件或 typed ref。上下文范围由工作模式决定（ADR-0008）。隐式字符串注入不允许成为后续工作的唯一依据。

### 纪律五：扩展点按用户诉求选择，不按插槽深浅

选择 dsh 扩展点的标准是能否满足已确认的交互基线（ADR-0007）。工作台替换 `sidebar` 渲染一级竖栏，左栏、主栏、副栏在 `main` keyed 面板内实现；dsh 能力满足诉求时照常复用（Settings、会话渲染等）。上游破坏风险靠契约测试和版本锁定兜底，不作为拒绝深插槽的理由。替换 `root` 仍需另立 ADR。

## 3. 包与 Bundle 目标拓扑

初始化骨架下的九包目录已删除（C-02）：它既不是目标拓扑，也不该在实现落地前呈现为可加载插件。实际目录按上表在各自 Feature 落地时新建；已落地的包以 `packages/` 目录为准（本文不维护清单，避免漂移）。包名统一使用 `@qiaozhi` scope。

| 目标包 | 形态 | 职责 |
|---|---|---|
| `orkest-contracts` | plain package | branded refs、贡献契约（含 executor）、availability vocabulary；**另有 `./client` 纯类型子路径**承载 SlotMap declaration merging（ADR-0010 决策 3）；无运行时行为 |
| `orkest-core-domain` | host library | Task、Room、Dispatch、Coordinator、工作模式、Attention 规则；宿主无关 |
| `orkest-core-storage` | host plugin | Core storage domain、幂等 operation 与恢复 |
| `orkest-core-service` | host plugin | Core 服务、执行绑定、对账、投影；拥有 `orkest-runtime` 存储域 |
| `orkest-runner-local` | host plugin | 本机运行时：CLI 检测、登录状态、额度读取，以及把执行器语义映射到 `ctx.subprocess` 的薄适配。**不自建进程管理**——spawn / 进程树回收 / 输出捕获由 dsh 的 subprocess seam 提供（ADR-0009 修订记录 P-SUBPROC）|
| `orkest-core-ui` | client plugin | 竖栏与五个工作面：任务 / 会话 / 项目 / **运行时（本机）** / 设置。运行时页属 Core——只装 Core 也要能回答「派给谁、为什么派不出去」；多机接入是后续插件 |
| `orkest-core` | bundle | 组合以上 Core 模块，是最小受支持 Orkest。F041 起插入六行：`core-storage` / `core-service` / `core-ui` + 执行器共享层（`orkest-runner-local`、`orkest-executor-shared`）+ `orkest-executor-dsh-native`——只装 Core 即可派工给 dsh 原生成员；执行器共享层不再是可选 bundle |
| `orkest-executor-shared` | host plugin | 执行器服务 `orkestExecutors`（F002 引入）：dsh Agent 运行时 face（scope / inbox / status）、会话所有权与接管、遥测与失败分类；执行器插件经 `orkestExecutors.register` 接入 |
| `orkest-executor-acp` | host library（无 `apply`） | ACP 协议族的协议层（F007 引入）：基于 `@agentclientprotocol/sdk`、接 runner 给出的进程 stdio；按字段镜像适配器接口，不 import 任何插件；不含任何 agent 名，具体 agent 由各执行器插件以「agent 档案」表达 |
| `orkest-host-tools-stub` | host library（无 `apply`） | 宿主工具的 stdio MCP 桩与预检（F007 裁决 #2，自 `executor-claude-code` 迁入）：Claude / OpenCode / zcode 共用一份；不进 bundle 行 |
| `orkest-cli-detection` | host library（无 `apply`） | CLI 探测结论 → 契约形状的映射（`detectionToProbe` / `detectionToRuntimeInfo` / `detectionFailure` / `failureClassOf`）与版本解析（`parseVersion` / `satisfiesVersionRange` / `versionWarningFor` 等）的纯函数（F033 D-015，自 `runner-local` 迁出）：`runner-local` 与各执行器共用，不注册服务、不持有状态；`detectCli` 本体（碰文件系统、经 runner 跑版本探测）留在 `runner-local`；不进 bundle 行 |
| `orkest-executor-dsh-native` | executor plugin（**随 Core 装载**，F041） | dsh 原生成员：经 `ctx.subprocess` 拉起 `dsh --profile orkest-member-<所属 profile>`（acp 组合的私有 profile，每成员一个进程），协议层用 `orkest-executor-acp`，交接走 MCP stdio 宿主工具；拉起前隔离核验（期望行集合快照、配置值、补丁 / hook sha256、旧版 settings.yaml 未导入即不拉起，静默失效 #50）；执行器 id `dsh-native`，组合 `dsh-native//<provider>%2F<model>/<effort>`；引导 / 排队置灰 |
| `orkest-executor-codex` | executor plugin | Codex app-server 适配 |
| `orkest-executor-claude-code` | executor plugin | Claude Code stream-json 适配 |
| `orkest-executor-opencode` | executor plugin | OpenCode 适配（ACP 族，`opencode acp`，R-001 已确认）：只含 OpenCode 档案，协议层用 `orkest-executor-acp` |
| `orkest-executor-zcode` | executor plugin | zcode 适配（自有 app-server 族，`zcode-app-cli app-server`，R-001 已确认；F008 引入）：不用 `orkest-executor-acp`，宿主工具用 `orkest-host-tools-stub`；成员进程经 `withZcodeIsolation` 拉起、每进程一个私有会话库（静默失效 #16 / #17）；可应答提问经 `answerInput`；停止、运行中追加与跨进程续接（`resume`）降级置灰 |
| `orkest-artifact` | capability（host + client plugin；F015） | Output revision 与 provenance：成员声明 / 用户登记的交付件生成不可变 revision（内容存 dsh `attachments`，回执带来源与快照质量），经 Core 的 `orkestOutputs` / `orkestFacets` 贡献 OutputRef 与「产出 N」；服务 `orkestArtifacts`（解析 / 取差）与浏览器 Remote；浏览器半边注册 `task.view` 的 `resources` 视图（产出 + 派工变更，变更读 Core `orkestWorkspace`）。依赖：Core 服务、dsh-base 的 `attachment-local`（服务 `attachments`）、客户端 `ui-primitives` / `ui-slots`（alpha，见 ADR-0004 修订记录 2026-10-09）。不进 Core bundle：开发 / 日用 / e2e 入口各自挂 `orkest-artifact` 行，去掉即卸载（历史不删） |
| `orkest-evidence` | capability | 证据、验收与验证独立性 |
| `orkest-full` | bundle | Core + 执行器 + 官方推荐能力 |
| `capability-template` | private，不发布 | 典型插件的最小实现，ADR-0010 决策 10 的实现证据；不进任何 bundle |
| 后续：`orkest-memory`、`orkest-automation`、`orkest-stats`、`orkest-runner-remote`（远程 runner + 机器接入管理） | 插件 | 按路线图立项 |
| 后续：Skill 与 MCP 管理插件（F024，v0.2 平台线） | 插件 | 管理 Skill、服务及能力组合，向 Core 提供版本化需求。Host 逐派工核验授权和实际工具范围，适配器负责装配与实效报告。见 [ADR-0016 §2.6](decisions/0016-cross-agent-orchestration.md#26-按派工装配能力) |

### 3.1 包与竖栏的映射

来源设计稿的竖栏九项在 Orkest 下分属不同提供者。**这张表是 F006 画「只装 Core」「装了插件」
两种形态的依据**：

| 竖栏项 | 提供者 | v0.1 状态 |
|---|---|---|
| 任务 / 会话 / 项目 / 运行时 / 设置 | `orkest-core-ui`（单 row，**五项**） | 交付 |
| 自动化 | Automation 插件 | **置灰 · 未开放** |
| 记忆 | Memory 插件 | **置灰 · 未开放** |
| 能力 | Skill 与 MCP 管理插件（F024） | **置灰 · 未开放**（F024 交付前） |
| 统计 | Stats 插件 | **置灰 · 未开放** |

几条容易搞错的边界：

- **设置必须留在 Core**：它是承载所有插件设置页的 shell（ADR-0010 §8）。做成插件的话，插件的
  设置页就没有地方去。
- **Artifact 与 Evidence 不占竖栏位**：它们贡献 `task.view`（资源视图、验收视图），存在感在任务
  工作面内部。不是每个插件都有竖栏图标。
- **运行时工作面属 Core，多机接入才是插件**：Core 的定义是「最小受支持 Orkest」，而核心旅程包含
  派工；派工前必须知道「派给谁、能不能派」，额度与登录态又是一等约束（PRD §3.4），看不到就是盲派。
  因此本机执行资源的可见性属于 Core。左栏固定一行（本机 hostname，沿用来源设计稿「机器一律用
  主机名」的结论），主栏是本机 runner 的 adapter 清单；**多机是增强**——没有它单机旅程照样完整，
  由后续的 `orkest-runner-remote` 承担（远程 runner + 机器接入管理，传输复用 dsh 的 ssh 家族）。
- **只有 dsh 原生执行器内置 Core**：它不驱动外部 CLI、是协调者的默认载体（ADR-0011），且没有它
  「只装 Core」就完全不能派工。codex / claude / opencode / zcode 一律插件。F041 起这条兑现为 Core 内置的
  `orkest-executor-dsh-native`（dsh ACP 子进程成员）连同执行器共享层；协调载体仍经 `ctx.llm`，不经成员进程。
- **「置灰」与「缺席」是两种语义**（PRD §3.3）：上表四个「未开放」项由 Core 硬编码置灰；而
  运行时插件未安装时**竖栏根本没有这一项**。规则：**对应插件首次发布即删除该硬编码行**，
  否则会出现「插件已存在但竖栏还灰着」的假象。

后续插件（Memory / Automation / Stats / Skill 管理）各自的贡献清单在立项时细化，不在此预先设计。

`orkest-contracts` 是纯契约包，不是隐藏的业务内核；它不得拥有存储、service、UI 或默认实现。

`orkest-executor-shared` 是**插件**（`apply` 注册 `orkestExecutors` 服务、持有 `orkest_executor` 存储域），不是库：执行器插件经服务注册接入，按字段镜像它的适配器接口、不 value-import 它（纪律三；2026-09-26 按 F007 文档检视 DOC-016 更正，原文误写为库）。跨执行器共享的**代码**放无 `apply` 的库包——`orkest-executor-acp`（ACP 协议层）、`orkest-host-tools-stub`（宿主工具桩）、`orkest-cli-detection`（CLI 探测映射与版本解析，F033），它们不注册服务、不持有状态。纪律三由门禁 `npm run check:plugin-imports` 守（F033 D-015）。

## 4. Core 服务边界

建议的 Cordis 服务：

```text
ctx.orkestTasks         Task canonical writes + reads
ctx.orkestProjects      Project / 代码仓引用
ctx.orkestRooms         Room、参与者、RoomMessage、路由偏好
ctx.orkestDispatch      Dispatch intent、工作模式、执行绑定
ctx.orkestCoordinator   建议的校验与仲裁；推荐的确认 / 拒绝 / 排期；按需调用协调者做分析；能力档次（ADR-0011；F005 落地于
                         orkest-core-service，Typert Remote 注册，写 HandoffSuggestion / ComboTier / CollabMetaSnapshot / CoordinatorCall）
ctx.orkestExecutors     执行器注册表与能力声明（ADR-0009）
ctx.orkestRuntimes      运行时注册表、CLI 检测、登录与额度
ctx.orkestProjection    Task / Room 读模型
ctx.orkestCapabilities  贡献注册与 availability
```

实现可以由一个或多个插件提供，但：

- Task 状态只由 `orkestTasks` 写；
- Room、参与者、RoomMessage 与绑定只由 `orkestRooms` 写；
- 执行只能经 `orkestDispatch` 启动并建立业务绑定；
- 建议（成员 `handoff` 或按需协调者）只是候选，由 `orkestCoordinator` 校验与仲裁后交给 `orkestDispatch`；
  校验层保证建议只能选「成员 + 工作模式」，不能自创模式、改上下文范围或绕过 `dispatch.policy`（ADR-0011 §7）；
- Projection 只读，不拥有 canonical 状态；提醒（Attention）是它从持久事实派生的视图，没有写 owner（F005）；
- Capability registry 只注册贡献，不授予权限或执行权。

## 5. 执行路径与宿主映射

```text
用户消息 ─▶ RoomMessage（Core 写）
            ├─ 有 @ ─▶ Dispatch（用户发起，目标为被 @ 的成员）
            └─ 无 @ ─▶ v0.1 显式拒绝并说明（没有常驻协调者兜底，ADR-0011 §7）

成员完成一轮 ─▶ 调用 `handoff` 工具给出建议 ─▶ 校验 ─▶ Dispatch(proposed, origin=member_recommended)
                └─ 未给建议 ─▶ Attention「已完成，等你决定下一步」

建议冲突 / 用户询问下一步 / 额度不足 ─▶ 按需调用 Coordinator（平价组合）
                └─ 分析 + 推荐 ─▶ 校验 ─▶ Dispatch(proposed, origin=coordinator_recommended) ─▶ 用户确认
Dispatch ─▶ 按工作模式组装上下文 ─▶ 执行器 ─▶ 运行时 runner ─▶ 本机 CLI
执行器消息流 ─▶ 执行器会话（执行事实） ─▶ ExecutionRef 状态观测 ─▶ Room 完整回答只读投影 / Attention
```

| Orkest 语义 | 宿主或执行事实 | 边界 |
|---|---|---|
| Project | 代码仓引用 | 不复制文件树；授权按真实路径 |
| Room | Orkest 自有 | Room 只持久化协作级事实与引用，界面按引用只读投影完整回答 |
| 成员执行 | 执行器会话 | 每个成员首次被派工时创建，之后续派 |
| Dispatch | 执行器会话引用 | 保存意图、模式与快照，不复制执行生命周期 |
| 执行过程呈现 | dsh 会话渲染（ADR-0009 §3 的验证顺序） | 工具细节与完整轨迹保留在执行器会话 |
| Settings | dsh Settings | Orkest 注册自己的 section；adapter 配置在运行时 · adapter 页 |
| Storage | dsh storage domain/form | 每个插件拥有自己的 domain |

## 6. 可选 Capability 模型

记忆的分域、Memory 插件与 Core 的交付边界、使用证据及 RSI 规划，见`记忆模块整体架构`。

### 6.1 贡献点（唯一清单）

只开放确有使用方的贡献点：

| 贡献点 | 使用方 | 开放时机 |
|---|---|---|
| `executor` | Codex、Claude Code、OpenCode、zcode 执行器插件；Core 内置的 dsh 原生成员执行器（F041） | v0.1 |
| `task.view`（**UI slot**） | Artifact（资源视图，F015 已用）、Evidence（验收视图，F016 已用） | v0.1 |
| `task.facet` | Artifact（`artifact.count`，F015 已用）、Evidence（`evidence.progress`「验收 N/M 已独立验证」，F016 已用） | v0.1 |
| `task.action` | Evidence（任务头「验收」动作 `evidence.open`，带 `focus` 打开验收视图，F016 已用） | v0.1 |
| `output.kind` | Artifact（`artifact`，F015 已用） | v0.1 |
| `dispatch.policy` | Evidence（「执行」只派给命令证据白名单内的执行器，建议 / 确认 / 交付三处判定，F016 已用；只能拒绝） | v0.1 |
| `room.participant` | v0.1 由 Core 内部实现 | 暂不对外 |
| `room.action` | Evidence / Memory 快捷动作 | 后续 |
| `room.context-source` | Memory | 后续 |
| `attention.source` | v0.1 由 Core 内部实现；Automation | 后续 |
| `activity.projector` | Automation、Stats | 后续 |

表中只有 `task.view` 是 **dsh ui-slots 意义上的 UI slot**（插件注册自己的组件），其余都是**声明式
数据契约**（插件给数据与元信息，Core 渲染）。这条区分是 ADR-0010 决策 2 的结论：徽标、动作按钮与
消息内产出引用都要与 Core 的排版、筛选和状态标记对齐，插件自画反而对不齐；只有整块复杂视图值得开
slot，且每多开一个就多一份随 alpha 上游维护的契约。

`task.view` 的宿主由 F009 落地：`orkest-core-ui` 的 `main` 条目在 `children` 里声明 `task.view`（keyed / root，owner `{ taskId, focus? }`——`focus` 由 F015 加入，ADR-0010 修订第 14 条，
类型见 `@qiaozhi/orkest-contracts/client`），按 `orkestCapabilities` 的 availability 渲染缺失态或插件视图。Core 另有一份**已知能力目录**
（contracts `KNOWN_PLUGIN_CAPABILITIES`：能力 id、包名、viewKey、tab、安装指引），只用于在插件未安装时给出安装指引——它**不是贡献点**，
不改变本表，也不接受插件写入。

新增贡献点必须回答：第二实现是谁、消费者是否不需要知道 provider、统一失败语义是什么、卸载后历史如何读取。**在 Artifact 与 Evidence 两个真实 provider 都完成既有贡献点验证前，贡献点清单冻结**；F010 只能从这两个真实实现提取共同模板，不得为“验证插件模型”预先增加接口。

### 6.2 准入与所有权

借鉴 Clowder 的 Host 权威原则：

- 插件声明是候选，不是授权；
- 贡献 identity 由 Core 根据安装包、版本和注册上下文确定，不能由插件自报扩大；
- 同一贡献 key 的跨插件冲突 fail loud；
- 必需贡献失败使对应能力 blocked，optional 贡献失败使能力 degraded；
- 插件停用不改写历史，卸载不级联删除 Core facts；
- policy 只能加严 Core 规则，不能放宽权限或来源要求。

### 6.3 Availability

```text
absent | available | degraded | blocked | failed | incompatible
```

Core Projection 必须区分能力未安装、能力失败和历史数据不可读取，不能把三者合成空白页面。

**UI 落点（ADR-0010 决策 4）**：dsh 的两条默认路径都会留下空白——keyed slot 未命中且该 slot 尚有
其它 entry 时渲染空的 `deadCell`，`SlotErrorBoundary` 捕获插件组件崩溃后同样渲染空 div。因此 Core
**不得依赖 slot fallback 表达能力缺失**：先用 `ctx.slots.entries()` 投影可用 key 集合，与
availability 交叉后自行渲染 `absent` / `blocked` / `degraded` / `failed` 四态的说明与恢复入口，
崩溃经 `onEntryError` 置为 `failed`。

### 6.4 典型插件的组成

一个 Orkest 插件由七部分组成。左侧三列说明谁提供、插件要做什么、Orkest 要定什么——**只有最后
三行是 Orkest 自有词汇，前四行全部复用 dsh 原生能力**（ADR-0010）。

| 部分 | 谁提供 | 插件要做的 | Orkest 要定的 |
|---|---|---|---|
| 身份与生命周期 | Cordis / dsh | `name` / `inject` / `apply(ctx)`；disposer 回收 | —（用原生） |
| 安装形态 | dsh bundle patch | 一行 row；`dsh.client` + `exports["./client"]`；安装需重启 profile | 是否进 `orkest-full` |
| 配置 | dsh `settings` / `ui-settings` | Schemastery `Config` + 注册设置页；用户改动**热生效** | namespace 命名 `orkest.<capability>`；凭据只存引用 |
| 竖栏图标 | dsh `sidebar.panellist` | 注册一个图标条目 | 竖栏三态与置灰 / 缺席口径（PRD §3.3） |
| 界面 | dsh `ui-slots` | 注册进 `task.view`，或自己的 `main` keyed 面板 | 开放哪些子 slot（§6.1）、视觉约束 |
| 业务贡献 | Orkest Core | `CapabilityDescriptor` + facet / action / policy / output.kind / executor | 契约形状与 owner 判定（§6.2） |
| 数据与历史 | 插件自有 storage domain | 正文自存；Core 只存 envelope | 卸载后历史读取与 availability 六态（§6.3） |

约束：插件组件只能使用 dsh `ui-primitives` 与 `--dsw-alias-*` 语义 token（不得自带主题，深色由
`body[data-ds-dark-theme]` 跟随）；不拥有 canonical 状态，只能调 Core 注册的 action。
`packages/capability-template/` 是这七部分的最小实现与回归载体。

## 7. 持久化、事件与恢复

Orkest Core 使用 dsh 当前公开的 storage domain/form 契约。各 capability 拥有独立 domain，禁止共享内部表或文档结构。

跨 domain / 执行器的动作采用可恢复 operation：

```text
1. Core 写 intent + operation id
2. 调用执行器或 dsh canonical service
3. Core 写 binding / settlement
4. 失败写 typed failure
5. 启动时对 pending operation 对账
```

不假设跨 storage domain 存在全局 ACID 事务。事件消费者必须幂等；投影可从 canonical facts 重建；进程内 `domain/changed` 不能被当作跨进程推送保证。运行时 runner 与宿主之间只传可序列化消息，为远程 runner 预留。

## 8. UI 与传输

- Core UI 通过 dsh client module system 加载。
- 工作台布局按 ADR-0007：Orkest 占用 `sidebar` 渲染一级竖栏，各工作面注册为 `main` keyed panel，并在面板内实现左栏、主栏、副栏。
- Orkest 替换两个 dsh shell（均以 bundle patch `disabled: true` 停用原 row，并重新声明其座位）：
  `ui-sidebar`（竖栏）与 `ui-settings-general`（设置壳，改为全屏工作面）。**重新声明的座位清单是
  升级时必须跟随的契约面**——漏声明任何一个座位都会让该座位的注册者静默失效（ADR-0007 修订记录第 3 条）。
- 竖栏图标经 dsh 原生 `sidebar.panellist` 贡献；插件装了才出现，卸载即消失。
- 视觉风格以 dsh 为准（`--dsw-*`、`ui-primitives`）；Table / Tabs / DatePicker 自建（ADR-0003 §3）。
- 执行过程优先复用 dsh 会话与轨迹组件（ADR-0009 §3）。
- 桌面 Web 端优先使用 dsh typed Remote/Gateway/stream，不预设独立 HTTP+SSE 是唯一 API。
- 移动端（F044 orkest-go）**直接消费同一套 Typert Remote**（一元 HTTP POST + `/api/remote.mux` 流，签名 cookie 认证；App 内经 xa 网关 HTTPS + 客户端证书或 SSH 隧道到达 Host，`Host` 头一律改写为 loopback，不改 dsh 配置），不另建 HTTP / SSE adapter；移动端需要的聚合读在 Core 投影上加只读方法（如 `watchActionInbox`），Core domain 仍不依赖任何客户端类型。信息架构与 web 同源（收件箱之外的任务 / 会话 / 项目 / 运行时四个面复用同一批门面方法与判定规则）；会话面的 dsh 会话与 web 一样经 dsh 自己的会话接口读取，且只在成员会话判定（`memberSessionIds`）通过后调用（2026-11-21）；dsh 会话在 App 里就是会话，判定通过后可像 web 一样对话（外屏的 dsh 会话卡走同一模块与判定）。（2026-11-19 修订，原「将来通过 application contract adapter 暴露 HTTP/SSE」作废，PRD Q-002 关闭。）

## 9. 上游依赖与契约验证

dsh 处于 `0.2.x-alpha`（F035 起锁 `0.2.1-alpha.1`）。运行时 peer 依赖使用精确版本，本地 clone 仅作只读参考；不得依赖 `packages/experimental/*`。Codex / Claude Code CLI 版本记录在兼容矩阵中。

契约验证分层：

- 宿主可行性验证（F001）：bundle/client 构建、侧栏替换与 main 面板、执行过程呈现路径、真实 CLI 最小闭环、首响基线；
- Core 与执行器 Feature：存储、恢复、续接、停止、追加消息、审批；
- capability features：只测试自身实际消费的扩展点。

不得用某一层的验证结果推导其它 seam 已经可用。

### 待上游开放的接口

Orkest 需要、dsh 当前未公开、因而登记为已知限制的接口。上游开放后另行立项接入，不挂靠无关 Feature。

| 需要的接口 | 现状 | 影响 | 出处 |
|---|---|---|---|
| 会话之外按 `callId` 定位轨迹：`conversation.session` 的 owner 接受 focus，或公开 `openView` 服务 | dsh 0.2.1 的轨迹视图只读 `conversation.session` 自带 store 的 `viewRequest`，`openView(view, focus)` 只注入给该座位自己的子视图 | 验收视图命令证据「看原文」能打开那次执行的会话并写明 `call_id`，但轨迹不自动滚到该调用 | F016 tasks T029（F016-CODE-027 / 065）
