# ADR-0006：Orkest Core 与组合式能力插件

日期：2026-09-17
状态：Accepted
关联规格：`docs/orkest-prd.md` §1、§3、§5

> 2026-09-17 修订说明（三）：bundle 包名采用 `@qiaozhi/orkest-core`（C-05），并记录九包骨架已删除（C-02）与该 bundle **尚未构成** §1 Core 契约的偏差，见文末「修订记录」。
>
> 2026-09-17 修订说明（二）：判定口径增加“先复用 dsh 生态现有插件”一步，见 §2“复用优先”。
>
> 2026-09-17 修订说明：按 ADR-0007（布局）、ADR-0008（Coordinator 与派工）、ADR-0009（执行器与运行时）同步本文：Core 增加 Coordinator 与执行器 / 运行时契约；执行绑定对象从 dsh 子 agent 改为执行器会话；贡献点清单改由架构文档 §6.1 单点维护；包名使用 `@qiaozhi` scope。

## 背景

Orkest 最初被设计为一个包含九个能力包的 dsh bundle，并把派工、证据、验收、溯源定义为统一领域层。进一步对照 dsh、Multica 与 Clowder 的源码后，确认这会产生两个问题：

1. dsh 已经拥有 Session、Subagent、Workflow、Workspace、Provider、Storage 和插件组装机制，Orkest 不应再复制一套执行平台。
2. Evidence、Memory、Automation、Stats 等能力具有明确的可选性，但如果 Task、Room 也完全可拔，插件之间就会各自发明归属、任务和会话模型，最终形成平行系统。

因此需要在“dsh 原版”和“完整 Orkest 能力集”之间定义一个稳定的产品边界。

## 决策

### 1. dsh 是宿主基线，Orkest Core 是最小产品层

不安装 Orkest 时，用户得到原版 dsh。这是宿主事实，不是 Orkest 的推荐配置。

安装 `@qiaozhi/orkest-core` 后，才进入受支持的 Orkest 形态。Core 是一个产品上不可拆的最小组合，至少包含：

```text
Orkest Core
├─ Task                 工作单位
├─ Room                 协作单位
├─ Dispatch             派工意图（含工作模式）
├─ Coordinator          Room 内的协调功能（ADR-0008）
├─ Executor / Runtime   执行器适配契约与运行时（ADR-0009）
├─ Execution binding    Dispatch 与执行器会话的绑定
├─ Activity / Attention 核心活动与待处理事项
└─ Core projection      Task / Room 的统一读取投影
```

Core 的产品契约是：Task、Room、Dispatch、Coordinator 和执行绑定必须一起存在。具体的执行器适配器（Codex、Claude Code）以插件形式交付，dsh 原生 agent 作为兜底。源码可以按模块拆分，但不得把 `task`、`room`、`dispatch` 暴露成可以单独安装后仍声称是完整 Orkest Core 的 profile bundle。

当前 dsh CLI 没有不可移除 bundle 依赖的强制机制，因此“不可拆”首先是 Orkest 的受支持配置和发布契约；未来若 dsh 提供 bundle dependency guard，再将其升级为机器强制门禁。直接移除 Core 后 dsh 仍可能启动，但该 profile 不再是受支持的 Orkest 配置。

### 2. Task、Room 与 dsh 对象不等同

```text
Orkest Task       ≠ dsh Goal（dsh Goal 是单个 session 的目标）
Orkest Room       ≠ dsh Session（Room 聚合用户与多个 agent 的协作）
Orkest Dispatch   ≠ dsh WorkflowRun / SubagentRun
Orkest Execution  → 执行器会话（Codex / Claude Code CLI 会话，或 dsh 原生 session）
Orkest Project    → 代码仓引用（主目录 + 参考仓库）
```

- Task 表示用户要推进的工作。
- Room 表示围绕工作进行讨论、路由、交接和人工介入的协作群组。
- Dispatch 表示一次派工意图，保存目标成员、执行组合、工作模式、发起方和父派工；上下文范围由工作模式决定。
- 执行器会话是具体执行载体，由执行器适配器驱动本机 CLI 产生（ADR-0009）。

判定口径：session 内的事交给 dsh（或执行器 CLI），跨 session 的事归 Core；两者都不满足的增强能力做成插件。

**复用优先**：任何以插件形态提供的能力（执行器、Artifact、Evidence、Memory、Automation、Stats、Skill 管理、运行时、UI 增强等），按以下顺序判定：

1. dsh 内置包是否已满足；
2. dsh 生态中是否已有插件满足：检索官方仓库 `packages/`、`awesome-dsh-plugin` 列表、dsh-market、npm 与 GitHub `dsh-plugin` topic；
3. 以上都不满足，才归入 Core 或自研插件。

复用前需核对许可证（无许可证的仓库不得复用代码）、维护活跃度、兼容的 dsh 版本与能力缺口；复用时锁定版本，必要时 fork。检索结论（候选、复用或不复用的理由）写入对应 Feature 的 design。

与 dsh 同类能力的对照（dsh `0.1.6-alpha.1`）：

| dsh 能力 | 作用范围 | Orkest 的处理 |
|---|---|---|
| `goal` / `ui-goal` | 单个 session 的目标 | 复用于 dsh 原生 session；跨 session 的工作单位由 Task 承担 |
| `plan-mode` / `ui-plan` | 单个 session 的计划模式 | 复用；Orkest 的“规划”工作模式是派工层面的约定 |
| `jobs` / `ui-jobs` | 单个 session 的后台作业 | 复用 |
| `schedule` / `ui-schedule` | 定时触发 | 复用触发能力；“定时创建任务”由 Automation 插件负责 |
| `ui-deliverables` | 单轮回复的产出文件 | 复用；跨任务的产出由 OutputRef 与 Artifact 插件负责 |
| `workflow` / `ui-workflow-run` | 单次工作流执行 | 暂不使用；编组由后续 Skill 管理插件提供 |
| `subagent-*` / `ui-subagent` | 父 agent 下的一次性或可续接子 agent | Codex / Claude Code 的实现只支持一次性运行，不作为 Room 成员载体（ADR-0009） |
| `skill` / `ui-skill` | 运行时发现与加载 skill | 复用；清单、下发与版本治理由 Skill 管理插件负责 |
| `workspace` / `ui-workspace` | 工作目录选择 | Project 的代码仓引用与其对齐，不复制文件事实 |

若上游补齐了跨 session 的任务或多 agent 协作能力，按本判定口径重新评估，能复用即复用。

Room 可以独立于 Task 存在，用于讨论，并可转成任务；Task 创建时默认创建一个主 Room。一个 Task 可以拥有多个 Room，一个 Room 最多绑定一个 Task。Room 结束不删除执行器会话、执行记录或历史输出。

### 3. Core 只拥有稳定工作语义，增强能力通过 Facet 贡献

可选能力不能修改 Core 的核心状态机或直接写 Core 存储，只能通过公开服务与事件贡献。贡献点清单、各自的使用方与开放时机只在 `docs/orkest-architecture.md` §6.1 维护，本 ADR 不再重复列出。

插件缺失时，Core 仍必须能创建 Task、Room、Dispatch，关联执行并展示核心活动。插件卸载不得删除历史事实；历史 facet 在插件不可用时显示为不可用或只读旧数据。

### 4. 发布形态分为 Core、Capability 和推荐 Bundle

```text
dsh-base + dsh-web-app
    = 原版 dsh

原版 dsh + @qiaozhi/orkest-core
    = 最小受支持 Orkest

最小 Orkest + 能力 / 执行器插件
    = 按需组合

@qiaozhi/orkest-full
    = 官方推荐组合，不是唯一安装方式
```

`@qiaozhi/orkest-full` 可以依赖 Core、执行器适配器、Artifact、Evidence 等包（v0.1 的组合见 PRD §3.3）；能力包可以独立开发和独立验证，但最终组合通过 Core 的契约接入，而不是互相 value-import 内部实现。

### 5. 事务与生命周期使用 dsh 事实 + Orkest 可恢复操作

Orkest 不复制执行器会话或 dsh 的 Session、Run、Queue、Provider 状态机。跨 storage domain 的操作不假设存在一个全局数据库事务，采用：

```text
持久化 Orkest intent
→ 调用执行器或 dsh canonical service
→ 持久化 binding / settlement
→ 失败写稳定终态
→ 重启按 operation id 对账
```

必须保留 PersonaHub 已验证的幂等、不覆盖历史、先记录意图再产生副作用和可恢复原则，但不能把 `better-sqlite3` 单库事务直接当成跨插件事务。

## 方案取舍

### 方案 A：零 Orkest 内核，所有能力完全可拔

不采用。它在安装层最灵活，但无法回答 Memory 属于什么、Automation 创建什么、Evidence 验收什么，并会诱发每个插件建立平行 Task / Room / Session。

### 方案 B：九个能力包全部强绑定

不采用。它把可选能力错误地变成产品前提，导致空壳包、未实现能力和单点失败扩大到整个 bundle，也违背 dsh 的组合式插件模型。

### 方案 C：最小不可拆 Core + 可选 Capability + 推荐 Full Bundle

采用。它保留稳定产品语义，又把 dsh 的插件能力用于真正可选的增强层。

## 后果

- Task、Room、Dispatch 成为稳定的 Orkest 工作语义，不再被 Evidence 或 Memory 绑死。
- Room 可以承载类似办公群的长期协作、参与者、@ 路由和人工介入。
- 执行器会话是唯一执行事实，Orkest 只保存业务绑定和投影。
- 现有九包骨架需要重构：`domain` 拆为 Core domain 与可选 capability domain，`api` 不再是所有能力的强制中心。
- F001 是宿主可行性验证；v0.1（MVP）的用户旅程由后续 Feature 完成，不能用插件加载成功替代产品闭环。
- 布局与信息架构由 ADR-0007 裁决（以设计稿为准）。

## 宿主路线复核触发条件

dsh 继续作为宿主基线；下列条件只用于把「宿主税」变成可观察的复核门，不代表达到阈值后自动迁移到独立 daemon。自 2026-10-09 起记录每次 dsh 升级的契约测试失败数、修复工时，以及高严重度缺陷的根因分类；满足任一条件时，必须新开一次 ADR 复核本决策：

1. 连续两次 dsh 升级各自造成超过 **3 个工作日**的兼容修复；
2. 连续两个 Feature / 发布周期里，来自 dsh 集成边界的高严重度缺陷占同期高严重度缺陷 **50% 以上**；
3. 一个 Orkest 必需能力因 dsh 缺少受支持扩展点而阻塞满一个发布周期，且无法以契约内插件方式实现。

复核时至少比较三项：继续插件形态并补契约门禁、将 application contract / runner 抽成宿主适配层、迁移为独立 daemon + 多客户端。未触发前保持 `core-domain`、可序列化 runner 消息与应用契约宿主无关，但不为假设中的迁移提前复制 dsh 的会话、执行或 UI 平台。

## 关联参考

- PersonaHub：`Task / Room / Dispatch / Activity / Projection` 建模。
- Multica：Issue、Runtime、Task Queue 的工程化工作流形态，但不复制其固定平台。
- Clowder：Thread、Participant、@ 路由、Pack/Plugin 准入、资源 owner 和 partial failure 语义，但不复制其强拟人产品内核。
- dsh：profile / bundle / patch、Cordis service/event、Session / Subagent / Workflow 及其生命周期。

本次源码核对基线：Multica `13706d60d`，Clowder AI `aa07349d`，dsh Windows 镜像 `0.1.1-rc.2`；这些坐标只用于追溯本次判断，不构成运行时版本约束。

## 修订记录

### 2026-11-10（F041：Core 含执行器共享层与 dsh 原生成员执行器）

- 推翻 2026-11-02 条目中「不补原生成员执行器、受支持 Core 仍依赖至少一个执行器插件才能派工」的部分（用户 2026-11-10，F041 spec Q-001 / Q-002）。
- `@qiaozhi/orkest-core` 现在插入六行：`core-storage` / `core-service` / `core-ui` + 执行器共享层（`orkest-runner-local`、`orkest-executor-shared`）+
  `orkest-executor-dsh-native`（dsh ACP 子进程成员，私有 profile 隔离）。执行器共享层不再是可选 bundle（`bundle/optional-bundles.json` 删去该条），
  只装 Core 即可派工给 dsh 原生成员；Codex / Claude Code / OpenCode / zcode 仍是可选执行器插件。
- Core 不可拆：执行器共享层与原生成员执行器都不可单独卸载（日用入口启动前把被单独停用的 Core 行恢复，`tools/dogfood/profile-maintenance.mjs`
  的 `CORE_ROWS`）。协调载体不依赖成员执行器（仍走 `ctx.llm`），原生成员不可用时 Core 其余旅程不受影响。
- 2026-09-17 / 09-18 / 09-27 条目里「执行器 / 运行时行仍由 profile 提供」的偏差，就执行器 / 运行时行这一项而言随之消除；收口条件中的
  「经 bundle 安装后跑通真实旅程」仍以 F041 收口证据为准。

### 2026-11-02（F014：dsh 原生的定位）

- PRD §3.3 / §4.6 原写「只装 Core 可以派工——派给 dsh 原生 agent」。代码里 `dsh_native` 只在契约词表、没有原生成员执行器，dsh 原生只经 `ctx.llm` 作协调载体。用户 2026-10-31 裁决（F014 spec Q-002）：v0.1 如实呈现为「只作协调载体、不接成员派工」，不补原生成员执行器；原生成员执行器另行立项。受支持 Core 因此仍依赖至少一个执行器插件才能派工。

### 2026-09-17（C-02 / C-05）

- **九包初始化骨架已删除**（C-02）。`packages/{api,automation,domain,memory,project-ext,runtime,skill-ext,stats}` 是初始化骨架、不是架构 §3 的目标拓扑，其 manifest 还把未实现的能力呈现为可加载插件（`main`/`types`/`exports`/`dsh.client` 指向不存在的 `lib/*`）。删除后仓库只保留已落地的 `core-ui`；目标包目录按架构 §3 在各自 Feature 落地时新建。「后果」中“现有九包骨架需要重构”一条据此执行完毕。
- **bundle 包名改为 `@qiaozhi/orkest-core`**（C-05，原 `dsh-orkest` 不带 scope）。
- **已知偏差（未收）**：§1 规定“安装 `@qiaozhi/orkest-core` 后，才进入受支持的 Orkest 形态”，且 Core 至少包含 Task / Room / Dispatch / Coordinator / Executor·Runtime / Execution binding / Activity·Attention / Core projection。但 `bundle/cordis.patch.yml` 当前**只挂 `core-storage` / `core-service` / `core-ui` 三行**（F003 T028 起；此前只有 `core-ui`），执行器 / 运行时行（F002）仍由 profile 提供、Coordinator（F005）与 Activity·Attention 未落地，不构成该最小组合。取名先行对齐架构 §3 的目标拓扑（避免日后对已安装 profile 再做一次破坏性改名），内容随各 Feature 落地补齐。**Core 模块齐备前，该 bundle 不得对外声称是受支持的 Orkest Core**，`bundle/package.json` 的 description 已如实标注。

### 2026-09-18（偏差的收口条件）

上一条「已知偏差（未收）」补上可判定的收口条件：当 Core 的七项语义（Task / Room / Dispatch /
Coordinator / Executor·Runtime 与执行绑定 / Activity·Attention / Core projection）都有可用实现、
`bundle/cordis.patch.yml` 的 rows 齐备、且一条真实旅程（新建任务 → 派工 → 真实 CLI 执行 →
停止 → 重启恢复对账）跑通时，即可收掉该偏差并恢复 §1 的表述——**时点是 Coordinator L0 落地
（PRD §7 的 F005），不是 npm 发布**。名实相符的条件是语义齐备，把它挂到发布会让偏差在整个开发期
一直挂着、失去提醒作用。


### 2026-09-27（偏差现状）

2026-09-17 那条「已知偏差（未收）」里写的「Coordinator（F005）与 Activity·Attention 未落地」已过时：
Coordinator L0 由 F005 落地（`packages/core-service/src/coordinator.ts` 的 `orkestCoordinator`，在
`dispatch-startup.ts` 实例化），提醒派生与活动呈现由 F005 / F009 落地（`packages/core-domain/src/attention-derive.ts`、
`packages/core-ui/src/client/views/task/activity-model.ts`）。**偏差仍未收**：按 2026-09-18 的收口条件，
`bundle/cordis.patch.yml` 仍缺执行器 / 运行时行（F002 的执行器仍由 profile 提供），「经 bundle 安装后跑通真实旅程」
也尚未发生。收口条件不变。
