# ADR-0004：上游依赖管理

> 2026-09-17 修订说明：补充 pnpm workspace/lockfile 决策，并移除会快速失效的上游包数量与具体 prerelease 版本陈述。

日期：2026-09-16
状态：Accepted
关联规格：`docs/orkest-architecture.md` §9

## 背景

ADR-0001 决定复用 dsh 执行层。需要确定如何依赖、如何跟踪上游、以及需要修改宿主行为时怎么办。

已核实的事实：

- dsh 的产品包以 MIT 发布至 npm（`@deepseek-ai/dsh-*`）；具体包数量和 prerelease 版本会快速变化，不作为 Orkest 稳定契约。
- dsh README 明示「THERE WILL BE COMPATIBILITY-BREAKING CHANGES」。
- `packages/README.md`：product 组声明 stable API，但 `experimental/` 无稳定性与支持承诺。
- 上游迭代极快（2026-09-15 核对时已至 PR #4192）。
- dsh 支持 patch 分层：`base bundle → 本 bundle → profile → $DSH_HOME → --patch`，后写覆盖同 id 的 row；`ctx.agentLoop`、`ctx.sessionPersistence` 等本就是可替换 seam。

## 决策

三层管理，各司其职。

### 第 1 层：运行时依赖 —— npm registry，锁精确版本

对宿主能力使用 `peerDependencies` + 精确版本（不加 `^`）。

理由：alpha 期 `0.x` 的 `^` 本就不保证兼容，而 dsh 明示会破坏兼容；宿主只能有一份实例，peer 语义正确。

**不得依赖 `packages/experimental/*`**（含 Agent Teams）。编排由 Orkest Core 的 Dispatch 与 Coordinator 负责（ADR-0008），执行由 Orkest 执行器负责（ADR-0009）；dsh 自带的一次性子 agent 不作为 Room 成员的执行载体。

### 仓库包管理器 —— pnpm

Orkest 仓库使用 pnpm workspaces，并在根 `package.json` 通过 `packageManager` 固定版本：

- dsh 源码与 `dsh plugin` profile 管理均使用 pnpm；
- Orkest 内部依赖使用 `workspace:` protocol；
- 提交 `pnpm-lock.yaml`，CI 使用 `pnpm install --frozen-lockfile`；
- `npm run verify` 可以继续作为公开脚本调用方式，但 npm 不负责安装 workspace。

F001 在任何依赖安装或构建前先完成上述迁移。不得同时保留“npm 安装 + pnpm workspace protocol”这种不可执行组合。

### 第 2 层：参考源 —— 只读本地镜像

`<local-workspace>/deepseek-harness` 作为只读上游镜像，随时 `git pull`。

- 用途：读实现、查扩展点、检索、对照产物。
- 纪律：永不在此修改代码。它是文档，不是依赖。
- **它不是构建依赖**：包依赖走 npm registry，部署与开源均不受影响；仓库不包含该镜像，他人 clone 本仓不受困扰。

### 第 3 层：修改宿主行为 —— patch 覆盖，不 fork

需要替换 dsh 的某个能力时，在 `bundle/cordis.patch.yml` 中以同 id 覆盖该 row，或实现可替换 seam 的 provider。禁止 fork。

### 例外：vendor 单文件

仅当 dsh 有段逻辑必须使用但未 public export 时，允许 vendor 单个文件至 `packages/<pkg>/src/vendor/`，规则：

1. 只复制纯函数与纯类型，不复制有状态服务。
2. 同目录 `README.md` 必须记录：来源包、上游路径、commit sha、复制原因、可删除的条件。
3. 每次升级 dsh 重新确认「上游是否已 export」，已 export 则删除 vendor 改为依赖。

### 兼容性防线

每个消费 dsh 扩展点的包提供 `tests/upstream-contract.test.ts`，对所依赖的扩展点做最小契约测试。升级 dsh 前先跑该测试。

理由：alpha 上游最大风险不是 API 改名（编译器会报），而是行为静默变化。

### 升级的触发与动作

**触发**：每个 Feature 收口时评估一次是否升级 dsh 与 CLI；倾向使用上游已发布的最新能力，不为求稳长期滞留。不做自动跟随。

**动作**（一次显式提交，四步缺一不可）：

1. 改精确版本，并同步根 `package.json` 的 `orkest.dsh`（`version` / `distTag` / `mirrorCommit`）；
2. 跑全量上游契约测试、真实 CLI 冒烟测试，以及 client 产物格式与 `PLATFORM_MODULES` 快照漂移检查；
   **升级 claude CLI 时**另按 ADR-0012 实测表逐行复查跨会话隔离（见下方「自建项的复查」与修订记录 2026-09-26）；
3. **任一项失败即锁回上一个已验证版本**，并记录失败项——上游明示会有破坏性变更，所以“尽量最新”必须配这道回退闸，不允许带着红测试留在新版本上；
4. 结果进兼容矩阵（dsh + 各执行器 CLI——codex / claude / opencode / zcode——各一列，以及被复用的生态插件版本；F007、F008 各加一列）。

### 自建项的复查与退出触发器

**复查（每次升级必做）**：Orkest 当前自建的每一项，在每次升级 dsh 时复查一次「上游是否已经
能替代」；可替代则改用上游能力，不为保留既有实现而滞留。复查清单至少包含：执行器适配层
（ACP 一族是否已可覆盖，见 ADR-0009「协议收敛观察点」）、client bundle 构建配置与
`PLATFORM_MODULES` 快照、被替换的两个 shell（`ui-sidebar` / `ui-settings-general`）、
自建的 Table / Tabs / DatePicker（ADR-0003 §3）、全部 vendor 文件，以及 Claude 成员的跨会话隔离
开关（ADR-0012：上游是否已提供有文档的开关，可替代内部代号 `CLAUDE_CODE_HARBOR_KITE`）。
这与 vendor 条款的第 3 条是同一条纪律，范围扩大到所有自建项。

**退出触发器**：版本锁与契约测试只保证升级时 fail loud，不保证「修得起」。因此为宿主选择设一个
可量化的重估闸门——满足任一条即触发重估（不是自动更换宿主，而是必须显式评估并记录结论）：

1. 单次 dsh 升级导致的契约修复工时 **> 8 小时**；
2. **连续两次**升级破坏会话接管（ADR-0009 修订记录 D-02 / D-06 的那条路径）；
3. 被替换的 shell 座位清单在一次升级中变动 **≥ 3 个座位**。

触发后的动作：在该次升级的提交中记录触发原因与评估结论（继续留在 dsh / 收窄耦合 / 另立 ADR 换
宿主）。每次升级的实际修复工时记入 PRD §3.4 的护栏指标「上游升级成本」——没有这个数，触发器
第 1 条不可判定。

### 第三方插件与生态复用的准入

复用优先（`SOP.md` 原则 2）不等于可以随意引入。准入规则：

1. **无许可证的仓库只读思路、不复制代码**（调研快照里有多个这类候选，见 `docs/research/2026-09-17-dsh-plugin-survey.md`）。
2. **进入 `@qiaozhi/orkest-full` 的第三方插件**必须同时满足：许可证兼容、在 Orkest 目标 dsh 版本上实测通过、锁精确版本、进兼容矩阵、记录 fork 退路（仓库与 commit）。任一条不满足只能作为“文档推荐”，不进 bundle。
3. **“参考实现”级复用**必须在对应 Feature 的 design 中写明**借鉴了什么、没借鉴什么**。理由是 F001 的教训：照抄 Multica 的 claude 调用方式但漏掉 `--permission-prompt-tool stdio`，审批能力会静默失效（表现为“工具莫名被拒”，不报错也不提示）。
4. 已评估、**暂不引入**的能力类候选：`dsh-context`（跨会话上下文仪表盘与上下文浏览器）。它对“上下文有来源”的核对很有用，但右侧栏面板只随 dsh 原生会话视图出现，Orkest 自己的工作面拿不到；且它的验证矩阵只到 dsh `0.1.5-rc.1`，不覆盖本仓目标版本。结论：v0.1 不进 `@qiaozhi/orkest-full`，也不作为开发期依赖；等它覆盖目标版本、且 Orkest 有明确消费点时重新评估。
5. 已评估、**暂不引入**的工程类候选：`upstream-radar`（价值在多插件 × 多版本矩阵监控，当前只有一个自有插件，且 `pnpm run ci:local` 已覆盖）、`dsh-testkit`（F001 的“干净临时目录 + 本地 registry”配方已能复现安装链路；它的 Docker 隔离价值在多 dsh 版本矩阵，留到 v0.1 收口做兼容矩阵时再评估）。

## 修订记录

### 2026-10-09：兼容矩阵加 zcode 列（F008 T016）

zcode 执行器（`orkest-executor-zcode`）进 profile 行（F002 验收补丁 `tests/acceptance/f002/profile.patch.yml`，日用叠加层以它为模板；e2e 由 `zcode: true` 开启），
兼容矩阵随之加一列。zcode-app-cli 是社区维护的终端客户端（MIT），它驱动的 ZCode 运行时随包分发，两者版本一并记录：

| 列 | 值 |
|---|---|
| zcode | zcode-app-cli `3.11.2-22`（`zcode-runtime 0.16.5`）；适配器缺省可信区间 `>=3.11.2 <3.12.0`（`DEFAULT_VERIFIED_RANGE`；区间外照常运行，探测带 `incompatible_version` 告警「不在已验证范围内」） |
| 其余列 | 不变（dsh `0.2.1-alpha.1` 起以 F035 收口记录为准） |

**升级 zcode-app-cli 时**另按动作第 2 步跑 `ORKEST_SMOKE=1` 的 `tests/smoke/zcode-isolation.test.ts`，并在冒烟前后对 `~/.zcode/cli/config.json`
做 sha256（静默失效 #16 / #17：私有会话库与 denylist 失效、用户默认模型被改写，CLI 都不报错）；任一不符按第 3 步锁回。

### 2026-10-09：Artifact 插件引入的 alpha 上游依赖（F015 T025）

`@qiaozhi/orkest-artifact`（F015）是第一个同时有宿主半边、浏览器半边与 Typert Remote 的可选能力插件，新增或首次在插件里消费下列
上游面，全部锁 dsh `0.2.1-alpha.1`（与 F035 起的全仓锁定一致），进兼容矩阵：

| 上游面 | 怎么用 | 锁定 / 来源 | 兼容性核对 |
|---|---|---|---|
| `@deepseek-ai/dsh-attachment` 契约 + `@deepseek-ai/dsh-attachment-local`（dsh-base 的 `attachment-local` 行，服务名 `attachments`） | revision 内容与「未经快照」交付件的落存：`saveFileStream` / `readFileStream`；`attachmentId = sha256:<内容 hex>`、读需保存时返回的完整 ref、完整性在流末尾校验（`ATTACHMENT_CORRUPT`） | 不进 package 依赖：插件按结构声明端口（`packages/artifact/src/ports.ts`），运行时取宿主注入的服务；存储在 `<DSH_HOME>/attachments/v1` | F015 T003 门前探针（`spikes/workspace-snapshot-probe/dq003-attachment/`）；`packages/artifact/tests/` 在本机有 0.2.1 检出时挂真实 `dsh-attachment-local`（`tests/support/attachments.ts`；篡改 → `hash_mismatch`、缺失 → `missing`） |
| `@deepseek-ai/dsh-client-ui-primitives` | 资源视图的按钮（`Button`）与 Markdown 正文（`MarkdownText`）；带行号的 hunk 视图自绘，**不用** `DiffBlock`（无行号列且会重新求差） | peer `0.2.1-alpha.1`；平台模块表成员（`build/platform-modules.json`），客户端产物里是 `require()` 不内联 | `build:artifact` 的产物纯度门（只允许平台模块与内联安全层）；`e2e/artifact-resources.spec.ts` 在真实 dsh 上渲染 |
| `@deepseek-ai/dsh-client-ui-slots`（keyed 座位注册） | 向 Core 声明的 `task.view` 注册 key `resources`；owner props 由 Core 展开传入 | peer `0.2.1-alpha.1`（平台模块） | 同上 e2e；座位由 Core 声明，本插件不声明新座位（静默失效 #3） |
| `@deepseek-ai/dsh-typert-protocol` / `dsh-typert-generator` | 浏览器 Remote 门面 `orkestArtifacts`（`list` / `revision` / `download` / `registerFromChange`）；构建期按 core-service 同一配方（`build/typert.ts`）生成 `./typert`、`./remote` | peer / 根 devDep `0.2.1-alpha.1` | 生成器在构建期校验导出与文件清单；e2e 经浏览器调用 |
| `@deepseek-ai/dsh-storage-domain` | 插件自有 domain `orkest_artifact` | peer `0.2.1-alpha.1` | `check:storage-optional` 覆盖（F015 T020） |

升级 dsh 时按本 ADR「升级的触发与动作」第 2 步，除全量门禁外加跑 `ORKEST_E2E=1` 的 `e2e/artifact-resources.spec.ts`（隔离 `DSH_HOME`）——
attachment 的 id / 完整性语义与 `MarkdownText` / `Button` 的 props 都是 alpha 面，变了不一定在编译期暴露。

### 2026-10-05：peer 不保证与宿主同一模块实例（BUG-20260929011）

「宿主能力用 `peerDependencies`、宿主只能有一份实例」的前提在实际装配下不成立：profile 经 `link:` 指回 Orkest 仓库，Node 按真实路径解析到仓库 node_modules 里 pnpm 自动装上的那份 peer，与宿主（dsh 镜像 / 安装目录）加载的不是同一份。对只用类型或纯函数的包无害；对**以模块内 `Symbol` 做身份的包**（`@deepseek-ai/dsh-scope` 的 `kScope`）是静默失效——宿主读不到 Orkest 打的作用域标记。

决定：这类包在运行时从宿主解析（`executor-shared/src/host-scope.ts`：进程入口 → 宿主的 `dsh-agent` → 它依赖的 `dsh-scope`），解析不到时退回自带副本并 warn；peer 声明保持不变（类型与版本锁仍靠它）。新引入的宿主包若以模块内 `Symbol` / `WeakMap` 做身份，同样处理，并在 `CLAUDE.md` 静默失效清单登记（第 21 条）。


### 2026-09-23：服务端 alpha.2 / 客户端 alpha.1 的版本分叉（已核对，暂不合并）

`F002` 升级服务端依赖时只改了半边，形成分叉，现如实记录（不是遗留待办的托词，而是本次核对的结论）：

| 面 | 锁定版本 | 出处 |
|---|---|---|
| 服务端（`dsh-agent` / `dsh-session*` / `dsh-storage-domain` / `dsh-subprocess*` / `dsh-scope` / `dsh-commands`） | `0.1.6-alpha.2` | `packages/executor-shared`、`packages/runner-local` 的 peer 与 `pnpm-lock.yaml` |
| 客户端（`dsh-client-*` / `dsh-web-frontend`） | `0.1.6-alpha.1` | 根 `package.json` devDeps、`packages/core-ui` peer |
| 根 `orkest.dsh` | `0.1.6-alpha.1` / `mirrorCommit 0d1f50007f` | 与客户端一致；`packages/core-ui/tests/platform-modules.test.ts` 断言它等于 `build/platform-modules.json` 的 `dshVersion` |
| 只读镜像工作副本 | `0.1.6-alpha.2`（`ddefc45fbc`） | 服务端结论与两次探针在此版本上取得 |

**为什么不在本次一并升到 alpha.2**：实测把客户端也升到 `0.1.6-alpha.2` 后，`npm run verify` 红两条——
`platform-modules.test.ts`（快照 `dshVersion` 与根 `orkest.dsh` 绑定）与 `manifest.test.ts`（TR-004 断言客户端 peer 版本）。
这两条正是该拦的门禁：客户端升级要连带重新生成 `build/platform-modules.json`、重跑 client 产物格式检查，
并重新派生 `F006` 的 `--dsw-alias-*` token 清单（alpha.2 比 alpha.1 多 2 个 alias）。按本 ADR「升级的触发与动作」
第 3 步，未过全量门禁即锁回已验证版本，因此改动已回退，仓库维持分叉现状。

**触发条件**：客户端升级与 `F006` 的 token 派生绑在一起，应在 `F006` 收口时作为一次显式升级提交完成
（四步齐全：改版本 + 同步根 `orkest.dsh` / `mirrorCommit` → 全量门禁 + client 产物格式检查 → 失败即锁回 → 进兼容矩阵）。
在此之前，**新代码引用服务端能力一律按 alpha.2 写**，不得以根 `orkest.dsh` 的 alpha.1 为准。

### 2026-09-26：F009 轨迹副栏引用 alpha.2 的客户端 Factory（分叉的一处扩展，F009 T026）

F009 的轨迹副栏复用 dsh 公开的 Component Factory `conversation.content`（F009 spec Q-004）。该 Factory 由上游 `c094b663fb`
引入，**只在 `0.1.6-alpha.2` 里**，不在锁定的客户端 `0.1.6-alpha.1`（`0d1f50007f`）里。处理：

| 面 | 做法 |
|---|---|
| 运行时 | 宿主缺 Factory（`renderFactorySlot` 不在）时，轨迹副栏写「当前 dsh 版本不支持在工作面内嵌轨迹（需要 dsh 0.1.6-alpha.2 及以上）」，不留空白；本机开发与 e2e 用的镜像 dsh 是 alpha.2，功能可用 |
| 契约测试 | `packages/core-ui` 以**只读开发依赖**引入 `dsh-client-ui-conversation` / `dsh-client-ui-trajectory` 的 `0.1.6-alpha.2`，`upstream-contract.test.ts` 读它们的产物锁定 Factory、`views` 位置、`conversation.session` 的 `view`、`[data-composer-seat]` 与 `trajectory` 的 id；这两个包不进客户端产物 |
| 其余客户端包 | 仍锁 `0.1.6-alpha.1`，整体升级仍按上一条修订的触发条件（四步齐全的显式升级提交） |

客户端整体升到 alpha.2 时，这两个开发依赖随之并入，本条失效。

### 2026-10-04：客户端整体升到 alpha.2，版本分叉收口（F033 T056）

F033 的竖栏要重声明上游 `sidebar.toggle.badge`，该座位只在 `0.1.6-alpha.2` 存在，因此按「升级的触发与动作」把客户端整体升级，
2026-09-23 与 2026-09-26 两条修订记录的分叉就此失效：

| 步骤 | 结果 |
|---|---|
| 1 改版本 | 根 `package.json` devDeps、`packages/core-ui` peer、`packages/contracts` 的 `dsh-client-*` / `dsh-web-frontend` / `dsh-agent` 由 alpha.1 改为 alpha.2；根 `orkest.dsh` 改为 `0.1.6-alpha.2` / `mirrorCommit ddefc45fbc`；`build/platform-modules.json` 的 `dshVersion` 同步（`PLATFORM_MODULES` 表与 alpha.1 相同，未变） |
| 2 门禁 | core-ui 上游契约与 `PLATFORM_MODULES` 快照（含 `DSH_MIRROR` 镜像比对）、manifest（TR-004）、client 产物格式全绿；真实 CLI 冒烟与全量门禁随 F033 的 verify 记录在提交说明；F006 alias 清单重新导出对比：alpha.2 只多两个本稿不用的 `document-preview` alias（见 `ui-reference/orkest-baseline/assets/tokens.css` 头注） |
| 3 回退闸 | 未触发 |
| 4 兼容矩阵 | dsh `0.1.6-alpha.2`（`ddefc45fbc`）· codex-cli `0.157.1` · Claude Code `2.1.280` · opencode `1.18.34` |

`dsh-client-ui-conversation` / `dsh-client-ui-trajectory` 仍作 core-ui 的只读开发依赖（只读产物做契约测试，不进客户端产物），版本与其余客户端包一致；
轨迹副栏的「无 Factory」说明分支留给更旧的宿主。

### 2026-09-26：claude CLI 升级须复查跨会话隔离（ADR-0012 后续行动 5）

ADR-0012 用上游**未文档化**的环境变量 `CLAUDE_CODE_HARBOR_KITE=0` 关闭 Claude 成员的跨会话通信，
它随时可能改名或失效，且失效时 CLI 不报错。实测表的正本在 ADR-0012「实测」一节，本条只规定升级时怎么复查：

| 表中行 | 复查方式 | 自动化 |
|---|---|---|
| 入站 socket 不监听、`ListAgents` 消失 | `ORKEST_SMOKE=1` 跑 `tests/smoke/claude-isolation.test.ts`（已在 `test:smoke` 内，即动作第 2 步的一部分） | 是 |
| 按名字 / 按 `uds:<socket>` 发往其他会话均失败 | `pnpm run probe:claude-isolation`（`tools/probe-claude-isolation.mjs`）：起一个不设开关的接收会话，发送方设开关后分别按名字与 `uds:` 地址调 `SendMessage`，接收方不得收到 | 半自动（要真实模型调用，约 5 次 haiku，不进 `verify`） |
| 子 agent 续派仍可用 | 同一探针：设开关的会话先用 `Agent` 派子 agent，完成后 `SendMessage` 续派，须返回 `success: true` | 半自动 |

探针对每个投递项都配**不设开关的对照组**，对照组没送达或模型没按要求调用工具时判「无效」（退出码 2）
而不是判通过——ADR-0012 起草时曾因手写 shell 传参错误让发送方没带上开关，得出「开关不拦出站」的
错误结论，对照组能当场暴露这类问题。退出码 1（与表不符）即下述处置；退出码 2 重跑一次。
任一行结果与表不符：按动作第 3 步锁回上一个已验证的 claude CLI 版本；若是开关改名，按 ADR-0012
决策 4 先用 `--disallowedTools SendMessage ListAgents` 临时止血，再修订 ADR-0012。

## 备选方案

- **方案 A：fork dsh**。优点是完全掌控。缺点是上游速度使每次同步成为合并冲突赌局；且产品包已发布到 npm，fork 无收益。
- **方案 B：git submodule 引入 dsh 源码构建**。优点是版本可钉。缺点是构建时间与复杂度大增，且他人 clone 需递归拉取，开源体验差。
- **方案 C（采纳）：npm registry 依赖 + pnpm workspace + 只读镜像 + patch 覆盖**。

## 后果

- 正面：部署与开源零负担，依赖对使用者透明。
- 正面：升级是显式动作（改版本号），不会被动跟进。
- 负面：升级需人工评估，不能自动跟随。
- 负面：契约测试需持续维护，但成本远低于一次静默破坏的排查。
- 后续行动：F001 建立首个 `upstream-contract.test.ts` 范式。
