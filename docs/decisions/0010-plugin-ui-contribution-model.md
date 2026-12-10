# ADR-0010：插件 UI 贡献模型与设置面归属

日期：2026-09-19
状态：Accepted
关联规格：`docs/orkest-prd.md` §4.7、§5.2、§6；`docs/orkest-architecture.md` §6、§8
修订：ADR-0007 §3 关于 `sidebar.panellist` 的放弃决议（见本文决策 5）
修订记录：2026-09-19（F006 设计稿定稿前置：置灰语义域、设置面归组、座位表纪律）、2026-09-20（嵌套座位纳入座位表；「插件」页替换路线裁决）、2026-09-20 二次（**第 7 条作废**：插件页改为贡献 tab）、2026-09-25（F005 实现期：settings namespace 命名改为 `orkest-<capability>`；组合配置与用户设置分层）、2026-10-07（F035：dsh 0.2.1 起插件配置改由 profile 承载的 Cordis Config，废止 settings 用户层），见文末

## 背景

来源设计稿（PersonaHub V3.44）写死了一条约束：「界面不是插件画的——插件在 manifest 里声明
`kind`、列名与动作，宿主渲染。插件能新增数据，不能新增交互范式。」
（`ui-reference/orkest-v1-draft/docs/implementation-notes.md` · 能力）

该约束在 PersonaHub 成立，因为那时宿主是自建的，没有插件客户端加载机制，声明式是唯一可行形态。
**在 dsh 上前提变了**，且与 v0.1 范围直接冲突：

1. dsh 的 `@deepseek-ai/dsh-client-ui-slots` 让客户端插件「定义并组合类型化 UI 区域」——注册组件、
   声明嵌套区域、附加作用域状态，四种组合形态（`single` / `list` / `keyed` / `chain`），
   编译期检查，冲突在插件加载时 fail loud。这是 dsh 的惯用法，不是绕路。
2. v0.1 随附的 Artifact（资源视图、revision 预览）与 Evidence（主张—论证—证据树、大纲副栏）
   要画的是整块复杂界面，声明式 `kind` + 宿主渲染覆盖不了；硬做等于在 Core 里写两个插件专用
   渲染器，插件边界就白拆了。
3. 插件配置（每个插件自己的设置项）在 dsh 侧已有完整实现：Host 的 `settings` / `settings-file`
   （按 namespace + schema 解析，用户覆盖优先，**变更热生效**）与客户端的 `ui-settings`
   （namespace 作用域读写、schema 校验、并发覆盖保护，并提供 settings chrome / pages /
   header actions / plugin tabs / onboarding 扩展点，自身不渲染界面）。

已核实的上游事实（dsh `0.1.6-alpha.1`，本地只读镜像 HEAD `0d1f50007f`）：

- **声明即认领**：`register()` 的 `children` 表声明子 slot，声明者成为唯一被授权渲染该 key 的
  entry；注册进未声明的 slot、重复声明、chain 缺 `select` 均在加载时抛错。
- **时序无关**：`ctx.slots.inject(key, cb)` 等待该 slot 被声明后才执行，因此 Core 与插件的加载
  顺序不影响结果；但座位**始终未声明**时回调永不执行、无异常无日志（ADR-0007 修订记录第 3 条
  已实测这一失败模式）。
- **同构先例**：`sidebar.right.pane.tab`（keyed，一个 tab 的正文由 tab 类型按 id 注册）的契约
  注释写明「某个 kind 没有生效的类型时，渲染 owner 的『没有东西能显示这个』提示，而不是空面板」。
- **缺失态陷阱**：keyed 分派未命中时，若该 slot 尚有其它 entry，渲染的是空的
  `<div data-slot-error>`（`deadCell`），**不是** `fallback`；只有一个 entry 都没有时才渲染
  `fallback`（`ui-renderer/src/client/scoped-slots.tsx`）。
- **崩溃隔离**：每个 slot entry 被 `SlotErrorBoundary` 包裹，组件崩溃只影响该 entry，会
  `console.error` 并回调 `onEntryError`；装配错误（`SlotAssemblyError`）则 rethrow，fail loud。
  默认 fallback 同样是一个空 div。
- **三层分离先例**：settings 的 slot **类型**归 domain base（`ui-settings`），**声明**归
  shell（`ui-settings-general`，它占用 `sidebar.settings` 并把设置渲染为 dialog），**注册**归
  各 feature 包（`ui-settings-models` / `ui-settings-plugins` / `ui-agent-preset` / … ；
  General 区的单行偏好由 `locale` / `ui-theme` / `ui-chat` / `ui-conversation` /
  `ui-permission-presets` 贡献）。

## 决策

### 1. 分层：Core 拥有壳，插件拥有自己视图的内部渲染

- **Core 拥有**：竖栏、左栏、主栏 / 副栏骨架、任务头、四视图 tab、唯一输入框、以及全部导航与
  状态投影。插件不得改动这些。
- **插件拥有**：自己那块视图的内部渲染，经 Core 声明的子 slot 注入。

判据与架构纪律五一致：扩展点按用户诉求选，不按插槽深浅；但**壳的所有权不可让渡**，否则一致性、
置灰规则与可访问性无人负责。

### 2. v0.1 只开一个子 slot：`task.view`

按架构 §6.1 的准入四问（第二实现是谁 / 消费者是否需要知道 provider / 统一失败语义 / 卸载后历史
如何读取）逐个评估，只有 `task.view` 四问全部答得上来：

| 候选 | 判定 | 理由 |
|---|---|---|
| `task.view`（keyed, root） | **开放** | 两个确定使用方（Evidence 验收视图、Artifact 资源视图），都是整块复杂界面；失败语义由本文决策 4 统一 |
| 任务 facet 徽标 | 不开 slot | 走既有 `task.facet` 数据贡献。徽标要与 Core 的状态标记同行排版、参与筛选与排序，插件自画对不齐 |
| 任务动作按钮 | 不开 slot | `task.action` 本就是数据契约（图标、文案、禁用态由插件给，渲染归 Core） |
| 消息内产出引用 | 不开 slot | v0.1 用 `output.kind` 的通用渲染（标题 + kind + 打开）。Artifact 需要自定义预览时再立项，那时才答得出「第二实现是谁」 |

一个 slot 足以证明模型成立；每多开一个就多一份要随 dsh 升级维护的契约。

`task.view` 规格：`kind: 'keyed'`、`scope: 'root'`（Orkest 工作面不是 dsh 会话区）、
`owner` 携带 task 上下文（至少 `taskId`）。形状照 `sidebar.right.pane.tab` 抄。

### 3. 类型三层分离

沿用上游 settings 的现成模式：

```text
orkest-contracts（纯类型，含 ./client 子路径）  定义 SlotMap 条目
        ↓ type-only import
orkest-core-ui                                  在 register 的 children 中声明
        ↓ type-only import
orkest-evidence / orkest-artifact               按 key 注册组件
```

`orkest-contracts` 增加一个 `./client` 纯类型导出承载 SlotMap declaration merging。插件只做
type-only import，没有值被导入，不违反架构纪律三。

### 4. 四种缺失态都不许留空白

上游的两条默认路径（keyed 未命中的 `deadCell`、`SlotErrorBoundary` 的 fallback）都是空 div。
因此 **Core 不得依赖 slot 的 fallback 表达能力缺失**。规则：

1. Core 先用 `ctx.slots.entries('task.view')` 投影出可用 key 集合，与 `orkestCapabilities` 的
   availability 交叉，自行渲染缺失态，**不调用 `renderSlot`**；
2. 插件组件崩溃时，Core 经 `onEntryError` 把该能力置为 availability `failed`，渲染原因与恢复入口；
3. 四种态必须可区分：`absent`（未安装，给安装指引）、`blocked`（已装但必需依赖/贡献失败）、
   `degraded`（可选贡献失败，视图可用但标注）、`failed`（运行中崩溃）；
4. 历史数据的可读性不依赖插件组件：能力不可用时由 Core 的 FacetEnvelope 投影显示「能力当前不可用」，
   而不是空白或删除数据（system-design §5.3）。

这四条是 availability 六态在界面上的完整落点。

### 5. 竖栏图标走 dsh `sidebar.panellist`（翻 ADR-0007 的放弃决议）

ADR-0007「修订记录（D-02 / D-06 / D-08）」第 2 条曾决定：`sidebar.panellist`、
`sidebar.brand.mark`、`sidebar.brand.name` 三个座位「明确放弃并在设计稿中记录原因」。

**`sidebar.panellist` 的放弃作废**，改为由 Orkest 竖栏重新声明。理由：

1. 语义本就对得上——它是「竖栏面板图标列表」（`kind: 'list'`，owner
   `SidebarPanelIconOwnerProps`），而 Orkest 的工作面也是 `main` keyed panel；
2. 放弃它等于插件没有标准方式往竖栏加入口，能力面只能由 Core 硬编码，与本 ADR 决策 1 冲突；
3. 沿用上游键名，dsh 生态中贡献竖栏图标的插件在 Orkest 下直接可用，不必维护第二套词汇；
4. 该座位已在 `packages/core-ui/tests/upstream-contract.test.ts` 的契约断言内，翻案不增加测试面。

`sidebar.brand.mark` / `sidebar.brand.name` 维持放弃，原因记入基线设计稿（F006）。

### 6. 竖栏的三种缺席语义必须分开

- **未开放**（v0.1 范围外，如自动化 / 记忆 / 能力 / 统计）：Core 渲染置灰项，文案写明「后续版本
  开放」；
- **未安装**（插件不在）：竖栏没有这一项，去设置的插件管理才看得到它可装；
- **已装但不可用**：图标在，带状态标记，可点进去看原因。

三者不得互相冒充。PRD §3.3 的「置灰」一律指第一种。

### 7. 插件配置用 dsh settings，Orkest 不自建

- 插件声明 Schemastery `Config`，注册一个 `settings.section`（或 Plugins 区内的
  `settings.plugins.tab`），用户在设置里改，**热生效**；
- namespace 命名 `orkest.<capability>`（如 `orkest.evidence`），一个插件一个 namespace；
  它与 storage domain 同名但是两套体系，不得混用；
- API key 等凭据只存引用，不写入 settings 文档明文（system-design §8）。

### 8. 设置面由 Orkest 提供全屏 shell，复用 `settings.*` 贡献契约

dsh 的设置壳（`ui-settings-general`）把设置渲染为 **dialog**，与设计稿的全屏设置页不符。采用与
`ui-sidebar` 相同的手法：

1. bundle patch 中 `- id: ui-settings-general` / `disabled: true`；
2. Orkest core-ui **重新声明该 shell 声明过的六个座位**——`settings.trigger`、`settings.header`、
   `settings.action`、`settings.close`、`settings.section`、`settings.onboarding`；漏声明任何一个
   都会让对应注册者静默失效。**这六座不是全部**：`ui-settings-general` 同时是 `settings.section`
   的注册者（id `general`）并在其下声明 `settings.general.item`，停用整个包时那一座也要重声明
   ——见修订记录第 6 条；
3. 设置作为 `main` keyed panel 全屏渲染，内部 `renderSlot('settings.section')` 吃下全部注册页。

**所有现有注册者零改动**，只是从 dialog 搬进全屏页。两个为 modal 形态设计的座位仍然声明：
`settings.trigger` 的内容渲染为竖栏设置入口，`settings.close` 的文案用于返回控件——注册者的文案
必须有落点。onboarding 步骤自带 modal surface，全屏页下仍可弹窗，不冲突。

**分组规则**：设计稿的「应用 / 工作区」两组按 **section id 前缀**（`app.*` / `workspace.*`）划分，
不使用 order 区间（区间是隐式约定，上游新增一页就会错位）。**不带 Orkest 前缀的一律归「应用」组**，
按 order 排在 Orkest 自有条目之后——上游注册者的 id 不归 Orkest 管，必须有兜底归属，否则新增页面
会掉出界面。

代价如实记录：Orkest 自此跟随两套座位清单（6 个 sidebar + settings 侧的 6 个 shell 座位
**加上被替换包的嵌套座位**，清单与逐座落点见修订记录第 6 条；v0.1 只停 `ui-settings-general`
一个包，共 7 座），上游契约测试相应扩展。

### 9. 视觉与写权限约束

- 插件组件只能使用 dsh `ui-primitives` 与 `--dsw-alias-*` 语义 token，**不得引用静态色值、不得
  自带主题**；深色由 `body[data-ds-dark-theme]` 自动跟随（同 F006 的样式规则）；
- 插件组件不拥有 canonical 状态，只能调用 Core 注册的 action（架构纪律五）；
- 插件停用不改写历史，卸载不级联删除 Core facts（ADR-0006 §6.2 不变）。

### 10. 示范插件

`packages/capability-template/`（private，不进 bundle、不发布）作为典型插件的最小实现，覆盖本文
七类组成：身份与生命周期、安装形态、配置、竖栏图标、界面（`task.view`）、业务贡献、数据与历史。

纪律：它必须能真装进 profile 跑通，否则会腐烂。验收路径 = 装模板 → 竖栏出现图标 → 设置里有它的页
→ `task.view` 里有它的视图 → 停用后该视图位置显示「能力当前不可用」而非空白 → 卸载后历史占位正确。
这条验收同时是本 ADR 的实现证据。

## 备选方案

- **方案 A：维持「宿主渲染、插件只给数据」。** 一致性最好，但 Artifact 与 Evidence 的界面无法表达，
  Core 里会长出插件专用渲染器，插件边界名存实亡。不采用。
- **方案 B：插件完全自由渲染（开放多个深 slot，甚至让插件占 `main`）。** 自由度最高，但壳的一致性、
  置灰规则、可访问性与缺失态无人负责，且每个 slot 都是要随 alpha 上游维护的契约。不采用。
- **方案 C（采纳）：Core 拥有壳 + 单一 `task.view` 子 slot + 声明式贡献点承担其余。** 用最小的新
  契约面证明插件自带前端的模型成立，其余能力沿用 dsh 原生词汇（slots、settings、panellist）。

## 后果

- 正面：插件能自带完整界面与配置，「各插件负责各自的实现与交互展示」这一理念真正成立。
- 正面：配置、竖栏、设置三块全部复用 dsh 原生能力，Orkest 不自建平行体系。
- 正面：缺失态规则统一，界面不会出现无法解释的空白。
- 负面：Orkest 多一个替换点（`ui-settings-general`），升级 dsh 时要跟两套座位清单。
- 负面：`task.view` 的 owner props 形状随上游 slots API 演进，需契约测试兜底。
- 后续行动：F006 按决策 6、8 补画竖栏三态、插件视图四态与全屏设置页；架构 §6.1 增加 `task.view`
  行；`capability-template` 在 ADR 落地后实现。

## 待确认问题

- [x] Q-001：`task.view` 的 owner props 最小字段集（`taskId` 之外是否需要 room / dispatch 上下文）。 — 决策：`taskId` 之外只加可选 `focus`（定位到一个 OutputRef 或一个派工），不加 room / dispatch 上下文（F015，见修订记录第 14 条）。
      → 首个消费它的能力 Feature（Evidence 或 Artifact）立项时关闭。
- [ ] Q-002：停用 `ui-settings-general` 后，上游全部注册者（models / plugins / plugin-inventory /
      unarchive-sessions / agent-preset，以及 General 区的 locale / theme / chat / conversation /
      permission-presets）在 Orkest 全屏 shell 下的真实渲染验证。→ 设置工作面 Feature，验证方式同
      F001 T021（真实环境 + 截图 + DOM 断言）。
- [ ] Q-003：`settings.onboarding` 在 Orkest 下是否需要接管——dsh 的首次运行引导与 Orkest 自己的
      引导可能重复。→ 设置工作面 Feature。


## 修订记录（F006 设计稿定稿前置，2026-09-19）

起因：F006（基线设计稿）起草时发现三处必须先在 ADR 层定，否则设计稿会成为事实上的裁决者——这与
F006 自己的不变量「设计稿不发明 PRD / ADR 之外的对象、状态与动作」冲突。以下四条在 F006 开工前生效，
F006 只引用、不重裁。

### 1. 置灰的语义域分两层，决策 6 的「一律指未开放」只管第一层

决策 6 的三语义讲的是**能力缺席**，作用对象是竖栏项、工作面、插件视图。界面上还有第二类置灰——
**操作不可用**，作用对象是按钮、控件、表单项，PRD §6「不能做的操作置灰并解释原因」说的是它。
两层语义域不同，**不得共用一套文案**。

| 层 | 作用对象 | 语义 | 文案模板 |
|---|---|---|---|
| 一 · 能力缺席 | 竖栏项 / 工作面 / 插件视图 | 未开放 | 「后续版本开放」 |
| | | 未安装 | 竖栏无此项，设置 › 插件 可装 |
| | | 已装但不可用 | 图标 + 状态标记，点入看原因 |
| 二 · 操作不可用 | 按钮 / 控件 / 表单项 | **后续版本开放**（v0.1 范围外） | 「后续版本开放」 |
| | | **执行器不支持**（能力位 false） | 「<执行器> 不支持<能力>：<一句原因>」 |
| | | **当前状态不允许**（状态变了就可用） | 说明所需前置状态 |

硬约束：**「执行器不支持」不得写成「后续版本开放」。** 排队追加取决于上游 CLI 有没有入队方法，
Orkest 承诺不了任何版本会开放；写成「后续版本开放」是对用户的假承诺。ADR-0009 修订记录
（F001 T015 / T016）第 1 条早已要求「adapter 能力声明须把『排队』『引导』拆成两项分别置位，
不支持的置灰并说明」；R-001 实测后，能力位是**四个执行器各不相同的矩阵**，不再是常量——
同一个按钮在不同执行组合下灰不灰、灰的原因都不同，界面必须按所选组合的能力位渲染。

落点：F006 `FR-003` / `FR-007` 按两层语义域画；F003 `spec.md` UX-004 的原措辞据此修正
（该处把「排队追加」与「工作模式选择」并列写「后续版本开放」，属层二冒充层一）。

### 2. 决策 7 / 8 / 10 的设置面归组按「主题合并 + 行内齿轮」修订

（原 F006 `spec.md` Q-006 的裁决，前置到本 ADR；用户 2026-09-19 三轮裁决。）

1. 决策 8 的「按 section id 前缀（`app.*` / `workspace.*`）分组」**保留为兜底归属规则**——它解决
   的是「上游新增页往哪掉」；导航组织另立一条：**按主题合并**，一个主题一个页，有宿主页的注册项
   并入（dsh General 的单行偏好与 Core 的协调全局默认同在「偏好设置」），无宿主页的才新开页
   （通知、系统诊断、关于）。两条规则不冲突。理由：全局规则「同一设置只有一个可编辑入口」不允许
   按所有者平行开页。
2. 决策 7 的插件配置落点细化为：**「插件」页行内齿轮就地展开**该插件注册的 `settings.section`，
   **不占一级导航**；深链 `设置 › 插件 › <namespace>`。升级为一级页的判据 = 无宿主页且配置量
   撑起一页（v0.1 无插件满足）。理由：导航预算属系统级主题，插件按定义是可选增强且数量不可控。
3. `plugins` + `plugin-inventory` 与 Orkest 插件管理**合并为一个「插件」页**：一张表三类行——
   Orkest 能力插件（装 / 停 / 卸 / 齿轮配置）、dsh 第三方插件（启停）、`orkest-core` 系统行
   （标「系统」，不提供停用与卸载，是 PRD §9 Q-015「卸载路径 patch 残留」的界面级防线）。
4. 决策 10 的验收路径中「设置里有它的页」**改为**「`设置 › 插件` 里有它的行内配置区」。
5. `unarchive-sessions`（已归档会话）**移出设置**：会话管理动作不是配置，入口移交 F011；
   F013 核对 dsh 原生侧的可达性兜底。
6. 界面上**不出现所有者分隔线或来源标记**：安装层级（PRD §5.1「原生 dsh → +Core → +插件」）
   体现在内容来源与启停生命周期上，不体现在视觉分区上。

### 3. 六个座位的重声明必须有逐座落点，并进验收断言

决策 8 第 2 条只说「漏声明任何一个都会让对应注册者静默失效」，没有留下可核对的载体——而这正是
`CLAUDE.md`「静默失效清单」第 4 条点名的风险（漏掉的座位不报错、不告警、不打日志）。补一条纪律：

**替换上游 shell 的 Feature 必须交付一张六行座位表**（座位名 → 在派生稿 / 实现中的重声明位置 →
承载的注册项 → 漏声明的后果），并把「六座逐一有落点，缺一即红」写进该 Feature 的验收清单。
F006 `design.md` §6 与 `AC-009` 承接设计稿侧，F013 承接真实渲染侧。

### 4. 插件的交互设计稿归各插件 Feature，Core 基线稿只画壳与缺失态

决策 1（Core 拥有壳、插件拥有自己视图的内部渲染）与决策 4（四种缺失态由 **Core** 渲染）已经划好了
实现的所有权线。**设计稿按同一条线切**——此前 F006 把 Evidence 的验收视图与 Artifact 的资源视图
正常态也列进了交付物，那是 Core 替插件做设计，与决策 1 冲突，也让基线稿提前背上插件的业务语义
（如 Evidence 的 `claimed` 状态机）。PRD §6 给 F006 的插件交付物本来就只有四样，且全是 Core 的
渲染责任。

| 归 Core 基线稿（F006） | 归各插件 Feature 的交互稿 |
|---|---|
| `task.view` 注入区的**边界标示**与正常态**占位**（标注「此处由 <插件> 渲染」） | 插件视图正常态的**内部内容** |
| 四种缺失态 `absent` / `blocked` / `degraded` / `failed`（决策 4 明定归 Core） | — |
| 竖栏**三态**（示例用占位图标） | 插件自己的图标与内页 |
| 设置 › 插件页的**表、齿轮与空展开区** | 齿轮展开后的**配置界面** |

三条纪律：

1. 插件交互稿**只消费 Core 基线稿已有的组件**与 `--dsw-alias-*` token，不自建第二套组件体系
   （决策 9 的延伸）。
2. 需要新组件时**先回写 Core 基线稿**再在插件稿里用；否则一致性、置灰规则与可访问性无人负责
   （决策 1 的理由）。
3. 插件稿与 Core 基线稿**同构**（可交互 HTML，自 Core 稿派生），README 写明派生自哪个版本的
   Core 稿。

落点：F006 `spec.md` §3 / `FR-008` / `Q-004`；`F010`（示范插件）、`F015`（Artifact）、`F016`
（Evidence）立项时各自增加「交互设计稿」交付物。

### 5. 决策 6 标题修正

原标题「竖栏的**两种**缺席语义必须分开」与正文三条不符，已改为「三种」。

## 修订记录（2026-09-20，F006 文档检视 F006-DOC-001 / F006-DOC-002）

### 6. 座位清单不止 shell 的六座：停用一个包，它声明过的**嵌套座位**也要重声明

决策 8 与修订记录第 3 条都只数了 `sidebar.settings` 的六个直接子座位。核对上游
（`deepseek-harness@0.1.6-alpha.1`）后发现这个数不全：`ui-settings-general` 这个包同时做**两件
事**——它既是 shell（声明六座），又是 `settings.section` 的一个注册者（id `general`，并在自己
下面声明 `settings.general.item`）。`bundle patch` 里 `disabled: true` 停的是**整个包**，因此
`settings.general.item` 的声明也一起消失，它的六个注册者（下表）会**静默失效**——正是静默失效
清单第 4 条点名的形态。

补一条纪律，取代修订记录第 3 条的「六行」：

**替换上游 shell / section owner 的 Feature，必须按被停用的包逐包列出它声明过的全部座位，一座
一行**（座位名 → kind → 重声明位置 → 承载的注册项 → 漏声明的后果），并把「逐座有落点，缺一即红」
写进验收清单。停用 `ui-settings-general` 时该表是**七行**：六个 shell 座位 + `settings.general.item`。
v0.1 Orkest 只停用这一个包（插件页改为贡献 tab，见修订记录第 8 条），因此座位表就是这七行。

`settings.general.item`（`kind: list`）在 `0.1.6-alpha.1` 的注册者（order 升序）：

| id | order | 注册包 | 内容 |
|---|---|---|---|
| `permission` | -20 | `ui-permission-presets` | 工具权限预设 |
| `language` | 0 | `locale` | 界面语言 |
| `appearance` | 10 | `ui-theme` | 主题（深浅色） |
| `font-size` | 11 | `ui-theme` | 字号 |
| `transcript-view` | 12 | `ui-chat` | 会话记录视图 |
| `composer-enter` | 20 | `ui-conversation` | Enter 提交行为 |

因此 Orkest 的「偏好设置」页 = **重声明后的 General section**（`renderSlot('settings.general.item')`
吃下上述六项）+ Core 自有的「协调」项。这与修订记录第 2 条「dsh General 的单行偏好与 Core 的协调
全局默认同在偏好设置」一致，只是把实现路径写实：不是把六项搬进 Core 自绘的表单，而是重声明它们
的座位、原样渲染注册者。

`settings.section`（`kind: list`）本身在 `0.1.6-alpha.1` 的注册者是五个 section：`general`(0)、
`models`(10)、`plugins`(15)、`agent-presets`(20)、`archived-sessions`(25)。
`ui-settings-plugin-inventory` **不是** `settings.section` 的注册者，它注册的是
`settings.plugins.tab`（见第 7 条）。

### 7. 「插件」页的合并路线：显式替换 `ui-settings-plugins` 的 section owner

> **本条已于 2026-09-20 二次修订中作废**（见修订记录第 8 条）：当前上游停用粒度是包、遮蔽注册拿不到
> 渲染权、重复声明 child slot 直接抛错，「只停 owner、留下同包注册者」没有装配路径。改为
> **Orkest 贡献一个 `settings.plugins.tab`**。以下保留为决策留档。

修订记录第 2 条定了「plugins + plugin-inventory 与 Orkest 插件管理合并为一个『插件』页、配置走
行内齿轮」，但没说这是**原样复用上游插件页**还是**替换它**。核对上游后只有后者成立：
`ui-settings-plugins` 已经拥有 `settings.section#plugins`，并在它下面声明了两级嵌套座位

```text
settings.section#plugins            (ui-settings-plugins 拥有)
  └ settings.plugins.tab   list     注册者：configurable(0, ui-settings-plugins)
                                          all(10, ui-settings-plugin-inventory)
      └ settings.plugin.item keyed  注册者（configurable tab 内，按 namespace keyed）：
                                    shell / agent-loop / subagent-model-selection / web-search
```

上游形态是「一个 section + 一条 tab 条 + 按 namespace 的配置卡」，与本 ADR 要的「一张表三类行 +
行内齿轮」不是同一个交互，原样复用做不到。裁决：

1. **Orkest 替换该 section 的 owner**（bundle patch 停用 `ui-settings-plugins` 的 section 注册，
   Orkest core-ui 以同一 id `plugins` 重新注册），并**重声明它声明过的两个嵌套座位**
   `settings.plugins.tab`（list）与 `settings.plugin.item`（keyed）。漏声明 `settings.plugins.tab`
   → plugin-inventory 的「全部」tab 静默消失；漏声明 `settings.plugin.item` → 四张随附配置卡静默
   消失。这两座与第 6 条的七座同表管理。
2. **行内齿轮 = 按 namespace 渲染 `settings.plugin.item` 的 keyed entry**，不新造第二套配置座位。
   keyed 未命中时由 Core 自己渲染「该插件未提供配置界面」——**不得依赖 slot 的 fallback**
   （静默失效清单第 3 条：keyed 未命中且该 slot 还有其它 entry 时，上游渲染的是空 div）。
3. `settings.plugins.tab` 的上游注册者在合并后**保留为页内 tab**：页内 tab 条 =
   Orkest 的「已安装」（合并表三类行）+ 上游注册的 tab（inventory 的「全部」）。合并的是**一级
   导航入口**（只有一个「插件」页），不是删掉上游 tab——注册者仍然零改动。
4. 「上游注册者零改动」（决策 8）的口径明确为：**注册者不改，owner 可以换**。换 owner 的代价就是
   第 1 点的重声明义务，落点是座位表与它的「缺一即红」断言。

落点：F006 `design.md` §6 座位表、`spec.md` `FR-009` / `AC-009`；真实渲染验证归 F013。

## 修订记录（2026-09-20 二次，F006 文档检视 Round 2 · F006-DOC-002）

### 8. 修订第 7 条：「插件」页改为**贡献一个 tab**，Orkest 不取 owner

第 7 条裁的「替换 `ui-settings-plugins` 的 section owner 并重声明它的两座」在当前上游**装配不出来**。
三条实测（dsh `0.1.6-alpha.1`）：

1. **停用粒度是包，不是注册**：`ui-settings-plugins/src/client/index.ts` 的同一个 `apply()` 同时
   注册 `settings.section#plugins`、`settings.plugins.tab#configurable` 和四张
   `settings.plugin.item` 卡（`shell` / `agent-loop` / `subagent-model-selection` / `web-search`）。
   bundle patch 的 `disabled: true` 跳过整个包——想「只停 owner、留下同包的 tab 与卡」没有这个开关。
2. **影子注册拿不到渲染权**：list slot 允许同 id 不同 `priority` 的**遮蔽**注册
   （`ui-slots/src/index.ts` 的 `entriesOfSlot`：每个 cell 取第一个未退位的 entry），但
   `renderSlot` 是**按注册项自己的 `children` 声明**授权的（`ui-renderer/src/client/scoped-slots.tsx`
   的 `boundRenderSlot`：`entry.children?.[key] === undefined` 即抛 `SlotOwnershipError`）。
   遮蔽者没有声明 `settings.plugins.tab`，就渲染不了它；而重复声明一个已被声明的 child slot
   会在注册时直接抛错（`slot "…" is already declared`）。两条路都不通。
3. **dsh 没有「第三方插件启停」这个能力**：`ui-settings-plugin-inventory` 的 tab 是**只读**清单
   （`enabled` / `disabled` / `conditional` / `preset` / `failed` 只是状态展示，没有启停动作）。
   第 7 条与修订记录第 2 条第 3 点设想的「一张表三类行」里那一类 dsh 第三方插件启停，上游本来
   就不存在，Orkest 要做就是自建一套写 profile 的能力——那是另一个 Feature，不是设置页的呈现问题。

因此第 7 条作废，改为：

**Orkest 不取「插件」页的 owner，而是往 `settings.plugins.tab` 贡献一个自己的 tab。**

```text
settings.section#plugins                      ← 仍归 ui-settings-plugins（零改动）
  └ settings.plugins.tab            list
      ├ orkest          (order -10)          ← **Orkest 注册**：能力插件管理表
      │   └ orkest.settings.plugin.item  keyed(namespace)   ← **Orkest 新声明**的子座位
      │        ← 行内齿轮按 namespace 渲染它；未命中时 Core 自渲染
      │          「该插件未提供配置界面」，不依赖 slot fallback
      ├ configurable     (order 0)            ← 上游「配置」tab + 它的四张卡，原样
      └ all              (order 10)           ← plugin-inventory 的只读清单，原样
```

守住的：一级导航仍只有一个「插件」入口（它由 Orkest 的全屏设置壳渲染）；插件配置仍是**行内齿轮、
不占一级导航**；深链 `设置 › 插件 › <namespace>` 仍成立；**上游注册者真正零改动、零丢失**，
不需要任何上游变更。

放弃的（如实记录，修订记录第 2 条第 3 点相应降级）：**不再是「一张表三类行」，而是「一页三个 tab，
Orkest 的表是第一个」**；dsh 第三方插件的启停不进 Orkest 的表——上游没有这个能力，v0.1 也不自建。
`orkest-core` 的「系统」行（PRD §9 Q-015 的界面级防线）仍在 Orkest 自己的 tab 里。

座位账本相应改变：Orkest **只停用 `ui-settings-general` 一个包**，座位表回到 **7 座**
（修订记录第 6 条）；`settings.plugins.tab` 与 `settings.plugin.item` **不再是 Orkest 的重声明
义务**（它们的 owner 没被动过），Orkest 只多一条**新声明**——`orkest.settings.plugin.item`，
类型按决策 3 的三层分离放进 `orkest-contracts/client`。

落点：F006 `design.md` §6（座位表回 7 座 + 新声明座位一行）、`spec.md` `FR-009` / `AC-009`、
`tasks.md` T036、线框 E2；真实渲染验证归 F013。

## 修订记录（2026-09-25，F005 T032 实现期）

### 9. 决策 7 的 namespace 命名改为 `orkest-<capability>`；组合配置与用户设置是两层

实测上游 settings（`packages/settings/settings/src/index.ts`，`NAMESPACE_PATTERN = /^[a-z][a-z0-9-]*$/`）：namespace
**不能带点**，`orkest.evidence` 注册即抛 `TypeError`。决策 7 的命名改为 **`orkest-<capability>`**（如 `orkest-core`、
`orkest-evidence`），其余不变（一个插件一个 namespace、与 storage domain 两套体系、凭据只存引用）。

另澄清「插件声明 Schemastery `Config`」与「用户在设置里改」是**两层**，不是同一个东西：`Config` 是组合配置（写在 profile 的
cordis.yml，装载时解析，dsh 设置面**不渲染**它）；用户可改、热生效的是经 `settings.installSection(owner, ns, schema, entry, hooks)`
注册的用户设置——装有 settings 服务时用户层覆盖组合配置，卸下时退回组合配置（上游 `agent-default-model` 同一做法）。

落点：F005 `design.md` §4「Core 服务」Config 段、`orkest-system-design.md` §8；`core-service` 的 `orkest-core` 分节
（`src/config.ts`、`src/index.ts`，测试 `tests/config-schema.test.ts`）。

## 修订记录（2026-09-26，F009 实现期）

### 10. 决策 4 补全 `incompatible` 的界面落点，`degraded` 明确为形态 B

决策 4 第 3 条只列了 absent / blocked / degraded / failed 四态，而 availability 有六态（system-design §5.3）。F009 落地时补齐：

- **缺失态（形态 A：一句原因 + 一个动作，不调用 `renderSlot`）**：`absent`（安装指引，去设置 › 插件）、`blocked`（按原因码写原因，
  多数给「重试」）、`failed`（加载失败指向 dsh 日志；渲染崩溃写错误消息并给「恢复」）、**`incompatible`**（写明需要的契约版本与插件的版本，
  去设置 › 插件）。
- **降级角标（形态 B）**：`degraded` 照常渲染插件视图，右上角 ⚠，提示哪个可选贡献不可用——它不是缺失态。
- 页面内规则：`available` / `degraded` 但 `task.view` 里没有该 key 时按 `blocked(view_missing)` 呈现（决策 4 第 1 条的交叉）；
  插件组件崩溃经 `onEntryError` 置为本页的 `failed(render_failed)`（第 2 条），记录只在页面内，不回写服务端。**（已由第 11 条修订：
  以上游退位为准，「恢复」= 重新加载页面。）**

落点：F009 `spec.md` FR-006 / FR-010、`design.md` §4 / §6；实现 `packages/core-ui/src/client/views/task/plugin-view-model.ts`、
`packages/core-domain/src/plugin-capability-availability.ts`；测试 `packages/core-ui/tests/plugin-view-host.test.ts`、
`packages/core-domain/tests/plugin-capability-availability.test.ts`。

### 11. 渲染崩溃以上游「退位」为准，「恢复」= 重新加载页面（F009 代码检视 CODE-001 / 027，2026-09-26）

第 10 条写的「经 `onEntryError` 置为本页的 `failed(render_failed)`，恢复清除标记并重新挂载」与上游语义不符：`ui-slots` 的
`reportEntryError` 对崩溃的 keyed 条目**永久退位**——`ctx.slots.entries` 仍保留它、`entriesOfSlot`（实际参与渲染的条目）跳过它，
同一条目再次上报直接返回、不再通知 `onEntryError`。按第 10 条实现时，「恢复」清掉页面标记后渲染出的是上游的空格子，且再也回不到
`failed`——正是决策 4 要防的「空白无解释」（静默失效清单 #3）。修订为：

- **判定**：`task.view` 中该 key 的条目 `entries` 有、`entriesOfSlot` 无（被退位）即 `failed(render_failed)`，这是持久事实，不依赖本页
  是否记到了错误；错误消息仍取本页 `onEntryError` 的记录，没记到时写「视图崩溃后已被宿主停用」。
- **恢复**：上游没有撤销退位的接口，只有重新挂载客户端才会复活条目——「恢复」= 重新加载页面，文案写明。
- 工作面订阅 `ctx.slots.subscribe('task.view')`（退位经它通知），在页卸载与退位都会重算页面事实。

落点：F009 `spec.md` FR-006、`design.md` §4 / §6、`docs/orkest-system-design.md` §5.3；实现 `packages/core-ui/src/client/plugin-host.ts`
（`slotHostOf` / `pluginPageFactsOf`）、`views/task/plugin-view-model.ts`（`pageFactsOf`）；测试 `packages/core-ui/tests/plugin-view-host.test.ts`、
`packages/core-ui/tests/workbench-wiring.test.ts`、`packages/core-ui/tests/upstream-contract.test.ts`（真实 SlotCore 锁定退位语义）。

## 修订记录（2026-10-04，F033 D-005）

### 12. 决策 6 增加一个**临时态**：「本版本稍后开放」

决策 6 的「未开放」只覆盖 v0.1 范围外的一级面（自动化 / 记忆 / 能力 / 统计），文案「后续版本开放」。竖栏里还有两项属 **v0.1 范围内、
但尚未建成**：项目（F012）与运行时（F014）。它们用专用文案「<名> · 本版本稍后开放」置灰，**不得借用「后续版本开放」**——那会把
本版本承诺的能力说成下一版本，与 PRD §3.3 冲突；反过来也不得把范围外的四项写成「本版本稍后开放」。

- 这是临时态：F012 / F014 交付时删除对应置灰，本条随之收窄；全部交付后本条失效。**F014、F012 已交付（2026-11）：两项临时置灰都已删除，本条失效；竖栏只剩决策 6 的范围外置灰。**
- 落点：`packages/core-ui/src/client/rail-model.ts`（`later_this_version` 一类已随 F012 删除，只剩 `future_version`）；测试 `packages/core-ui/tests/rail-collapse.test.ts`、
  `e2e/rail.spec.ts`。
- 竖栏座位的重声明与落点见 ADR-0007「修订记录（F033 D-005）」；本 ADR 决策 5 的 `sidebar.panellist` 由此兑现（插件区逐面板渲染，
  无图标条目时渲染带名字的兜底按钮，不落上游 fallback，决策 4 / 静默失效 #3）。

## 修订记录（2026-10-07，F035 T013）

### 13. 决策 7 与修订第 9 条：dsh 0.2.1 起插件配置走 **profile 承载的 Cordis `Config`**，不再注册 settings 用户层

dsh 0.2.1 把「用户可改、热生效」的插件配置统一到 Cordis `Config` 本身：值写在当前 profile 的 `cordis.patch.yml` 本行的
`config:`，由上游配置编辑器（`@deepseek-ai/dsh-config-editor`）编辑——写入前用 `resolveConfig()` 校验完整 Config（不过即拒、
文件不动），再经 Loader 生效；需要热生效的字段声明为 **`.volatile()`**（类型 `Volatile<T>`），变更经 `loader/volatile-update`
落到运行中的引用、插件不重启，读取点在每次操作开始时 `.get()`；普通字段照旧走 Loader 的重启生命周期（上游
`docs/cookbook/adding-a-settings-card.zh.md` §1）。修订第 9 条的「组合配置 + `settings.installSection` 用户层」两层模型由此作废：

- Orkest 插件的可调项一律声明在自己的 `Config` 里，热生效的标 `.volatile()`；写入校验（原 `installSection` 的 `validate` 钩子）
  移进字段的 Schemastery 约束（如 `.pattern()`），由配置编辑器在写入前执行。不再注册 settings namespace；`orkest-<capability>`
  命名只在仍需 settings 文档的场合沿用（v0.1 目前没有）。
- 旧的用户层值（dsh 0.1.6 `settings.yaml` 的 `orkest-core` 节）**只提示、不迁移**（F035 spec Q-001）：本机无值，自动导入依赖
  启动顺序、错过即静默丢值。
- 配置编辑器只写 profile patch 层，被 home patch 或命令行 `--patch` 覆盖的行拒绝写入（「overridden by a home patch or command-line
  overlay」）——所以 Orkest 的行必须作为 **bundle 层**装入 profile（F035 DQ-002 / T017），不能再用 `--patch` 挂。
- 凭据仍只存引用（决策 7 第三点不变）。

落点：F035 `spec.md` FR-004、`design.md` §3 / §4；`core-service/src/config.ts`（`coordinator.defaultCarrier` 为 volatile，
`DEFAULT_CARRIER_PATTERN` 与 `parseComboRef` 一致）、`src/index.ts`（删除 `SettingsLike.installSection`）；测试
`core-service/tests/coordinator-volatile-config.test.ts`（真实 Loader + 编辑器的 `resolveConfig` 校验步）、`tests/config-schema.test.ts`。

## 修订记录（2026-10-09，F015 T014）

### 14. 关闭 Q-001：`task.view` 的 owner props = `{ taskId, focus? }`

首个消费 `task.view` 的能力 Feature（F015 Artifact）立项时关闭（F009 spec IR-001 的约定）。

- `taskId` 之外只加可选 `focus`：`{ kind: 'output', outputRefId }` 或 `{ kind: 'dispatch', dispatchId }`，用于从 Room 的产出行
  / 派工行跳到资源视图时定位。插件视图本身按任务呈现，房间与派工只是定位目标，所以**不**加 room / dispatch 上下文。
- 插件不得把 `focus` 当作状态来源，只在挂载 / 变化时滚动定位；不带 `focus` 时 owner 只有 `taskId`，旧插件看到的形状不变。
- 落点：`packages/contracts/src/client.ts`（`TaskViewFocus` / `TaskViewOwnerProps`）、`packages/core-ui/src/client/views/task/plugin-view-model.ts`
  （`taskViewOwnerOf`）、`plugin-view-host.tsx`；测试 `packages/core-ui/tests/plugin-view-host.test.ts`。F015 `design.md` §4。

## 修订记录（2026-10-10，F016 代码检视 F016-CODE-027 / 065）

### 15. `task.view` 的 owner props 只追加可选 `navigate`

修订 14 定下 owner props = `{ taskId, focus? }`。F016 验收视图的证据行要能跳回会话里的派工与执行（「这次给了它什么」、命令证据「看原文」）
与资源视图里的产出，插件视图需要请 Core 导航，故**只追加**可选 `navigate(to: TaskViewNavigation)`：

- `{ kind: 'room', dispatchId, executionId?, callId? }`：切到会话页签、聚焦该派工（时间线滚到派工行，轨迹副栏打开该次执行，写明要回看的 `callId`）；
- `{ kind: 'view', viewKey, focus? }`：切到 `viewKey` 所在的插件页签并带 `focus`（与任务头动作同一机制）。
- 只做导航、不带状态；宿主不提供时插件把跳转入口渲染为纯文本，旧插件看到的形状不变。修订 14「不加 room / dispatch 上下文」仍成立——
  `navigate` 是插件发出的导航请求，不是 owner 给插件的上下文。
- 轨迹按 `callId` 自动滚动缺上游接口，登记在 `docs/orkest-architecture.md` §9「待上游开放的接口」。
- 落点：`packages/contracts/src/client.ts`（`TaskViewNavigation` / `TaskViewOwnerProps.navigate`）、`packages/core-ui/src/client/views/task/plugin-view-host.tsx`、
  `workbench.tsx`；测试 `packages/core-ui/tests/task-view-navigation.test.ts`。F016 `tasks.md` T029、`design.md` §6。

## 修订记录（2026-11-07，F013 设置工作面）

### 16. 决策 8 与修订 6 / 7 / 8 在 dsh 0.2.1 下不再执行：保留 dsh 设置壳，Orkest 页注册进 `settings.section`

决策 8「停用 `ui-settings-general`、Orkest 自做全屏设置面」与修订 6（重声明设置壳的座位）、7 / 8（「插件」页 tab、`settings.plugin.item`）
**不再执行**（用户 2026-11-06，F013 spec §7 Q-001 / Q-002）。理由：

- dsh 0.2.1 的设置壳占 8 座（7 座 + 嵌套的 `settings.general.item`），还负责首启引导调度、API key 引导、竖栏连接 / 更新指示与快捷键；
  整壳替换要把这些全部重写，漏一处即静默失效 #4。
- dsh 0.2.1 已有完整的插件管理：`pluginManager` Remote（启停 / 安装 / 卸载）与插件面板，每个插件行能单独开关；修订 8「插件清单只读」已过时。

现行做法：

1. **设置页**：Orkest 的页注册进 dsh 设置壳的 `settings.section`，排在 dsh 自带页之后——「任务与协作」（order 30）、「执行器」（31）、
   「代码仓」（32，只读总览）由 core-ui 注册，「通知」（33）由通知插件自己注册（插件之间不 value-import，#5）。编辑某个配置命名空间的页
   按该命名空间**在服务**注册（`configForms.whileServed`）；插件没装、被停用或宿主不在本机时页面不出现。常规页加一行「Orkest」
   （`settings.general.item`，order 101：版本、Core 状态、数据目录），常驻。
2. **写入**：设置页直接调 `remote.settings.mutate(ns, ops, expectedRevision)`，按 `settings/conflict` / `settings/rejected` 与正文分类
   （覆盖层固定、非 volatile、插件不在运行、schema 原文），失败后重读生效值；分类与文案在 contracts 的 `settings-write.ts`，core-ui 与 notify 共用。
   插件配置字段改为 volatile、使用时现读（F013 T007–T011）。
3. **插件管理**：复用 dsh 插件面板；Orkest 可选插件以 **bundle 层**装入（`bundle/optional-bundles.json`），面板按包列出。
   插件详情配置页注册进 `plugins.row.config`（键 `<包名>#<行 id>`）：`summary` 一句话，`page` 与设置页同一组件，拿不到 `form`（行停用 /
   启动失败）时写明没在运行。工作面的「去启用 / 去配置」经可选的 `pluginNavigation.openBundle` 直达对应包。
4. **Core 行被单独停用**（插件面板能逐行开关）：只停界面行会让竖栏与设置入口消失、界面上无法恢复。日用入口启动时自动撤销该行的停用标记
   并写明原因，Core 行详情页顶部提示「要停用 Orkest 请停用整个 Orkest Core」（F013 FR-012，用户 2026-11-06）。

不变：决策 4（keyed 缺失态不靠 fallback）；决策 6 的置灰语义；修订 13（插件配置由 profile 承载的 Cordis `Config`）。
本条取代决策 8 中「停用设置壳」「全屏设置面」「按 section 前缀归组」的部分与修订 6 / 7 / 8；`ui-sidebar` 的停用与座位重声明（ADR-0007）不受影响。

- 落点：`packages/core-ui/src/client/settings/`、`packages/core-ui/src/client/plugin-bundles.ts`、`packages/notify/src/client/settings-*`、
  `packages/contracts/src/settings-write.ts`；上游契约测试 `packages/core-ui/tests/upstream-contract.test.ts`（三个座位与 owner props、
  `configForms`、`pluginNavigation`）；e2e `e2e/settings-pages.spec.ts`、`e2e/settings-overlay.spec.ts`、`e2e/settings-plugins.spec.ts`。
  F013 `design.md` §2 / §6 / §9。
- 残余风险：dsh 改了这两个座位或 `plugins.row.config` 的契约，Orkest 页会静默消失——由上游契约测试锁定。

