# ADR-0007：工作台布局以设计稿为准，替换 dsh 侧栏

日期：2026-09-17
状态：Accepted
修订：2026-09-17（F001 T014/T021/T029 实测，见文末「修订记录」）
关联规格：`docs/orkest-prd.md` §6；取代 `0003-ui-reuse-and-slot-depth.md` §2「插槽深度约束」及架构文档纪律五中的同类表述

## 背景

ADR-0003 §2 规定“能用浅插槽达成的，不替换深插槽”，替换 `sidebar` 或 `root` 必须先证明浅插槽无法表达。这是一条从宿主破坏面出发的技术偏好，与用户诉求无关。

v0.1 的交互基线已经明确：从 PersonaHub 设计稿裁剪，完整实现“任务”工作面，前端交互和大体布局以设计稿为准，dsh 原有界面不必完整保留。设计稿的布局是：

```text
┌────┬──────────┬───────────────────────────┬──────────┐
│竖栏│ 左栏     │ 主栏                      │ 副栏     │
│    │ 定位对象 │ 当前判断与操作             │ 活动/轨迹 │
│    │          │ [唯一输入框]              │ /大纲/预览│
└────┴──────────┴───────────────────────────┴──────────┘
```

只使用浅插槽时，已核实到以下问题（dsh `0.1.6-alpha.1`）：

- `sidebar` 由 `ui-sidebar` 占用，展开态包含品牌、新会话按钮、面板入口和工作区/会话列表。它与 Orkest 左栏重复，折叠态也带有 dsh 自己的控件。
- 执行器若以自定义 dsh Agent 接入，Codex/CC 会话会出现在 dsh 会话列表中，与 Room/任务导航形成第二套入口。
- `rightbar` 只随当前 Conversation 的 Session 渲染，非 `conversation` 的 main 面板拿不到 Session 绑定，无法承载设计稿的副栏。

## 决策

### 1. 扩展点深度由用户诉求决定

选择宿主扩展点时，判断标准是能否满足已确认的交互基线，而不是插槽深浅。上游破坏风险通过契约测试和版本锁定处理（ADR-0004），不再作为拒绝深插槽的理由。

### 2. 替换 `sidebar`，保留 dsh 应用框架

```text
┌────┬──────────┬───────────────────────────┬──────────┐
│竖栏│ 左栏     │ 主栏                      │ 副栏     │
└────┴──────────┴───────────────────────────┴──────────┘
 ↑ Orkest 占用 `sidebar`   ↑ 三栏都由 Orkest 的 `main` keyed 面板渲染
```

- Orkest 提供 `sidebar` 的占用者，渲染设计稿的一级竖栏，并消费框架传入的 `SidebarOwnerProps`（`collapsed`、`width`）。
- 左栏、主栏、副栏由 Orkest 注册的 `main` keyed 面板统一渲染；Orkest 工作面不使用 dsh `rightbar`。
- 保留 dsh 的 `root` / AppFrame、主题、设置、弹窗和 `main` 切换机制。只有这些部分无法满足已确认的交互时，才另立 ADR 讨论替换 `root`。
- 竖栏保留一个 dsh 原生会话入口（`conversation` 面板），用于兜底执行器和调试；dsh 的工作区/会话列表不出现在竖栏里，导航归 Orkest 的左栏。
  **〔2026-10-12 F011 改写，见文末「修订记录（F011 会话工作面）」〕** 竖栏「会话」改进 Orkest 会话面；dsh 原生会话入口挪进会话面的 dsh 分类（列表 + 「在 dsh 会话页打开」兜底）。

### 3. 被替换侧栏内的座位必须显式处理

`ui-sidebar` 声明的内部座位（`sidebar.panellist`、`sidebar.workspaces`、`sidebar.settings`、`sidebar.footer.action`）会随侧栏一起消失。Orkest 竖栏对每个座位逐一决定：重新声明，或提供等价入口，或明确放弃并记录原因。设置入口不得丢失。

### 4. 实现方式在 F001 中验证后定稿

以下事项在 F001 宿主可行性验证中给出结论，并回写本 ADR → **结论见文末「修订记录（F001 T014 / T021 / T029，2026-09-17）」**：

- 让 Orkest 成为 `sidebar` 唯一占用者的方式：通过 bundle patch 移除 `ui-sidebar` 所在的 row，或者由同一个 `single` 插槽的注册覆盖；
- 上一条对依赖 `ui-sidebar` 的其它 dsh 插件有什么影响；
- `sidebar` 占用者契约与 `layout` 服务的契约测试。

## 备选方案

- **方案 A：保留 dsh 侧栏，把它的折叠态当作竖栏。** 不替换宿主外壳，但展开态会出现重复导航，竖栏里也有 dsh 自带的控件，达不到设计稿的布局。不采用。
- **方案 B（采纳）：替换 `sidebar`，其余三栏在 `main` 面板内实现。** 达到设计稿布局，同时保留 dsh 的应用框架。
- **方案 C：替换 `root`，完全自建应用外壳。** 布局最自由，但要重建主题、设置、弹窗和面板切换，目前没有必须如此的诉求。暂不采用。

## 后果

- 正面：一级导航和三栏布局与设计稿一致，导航入口唯一。
- 正面：“是否满足诉求”成为扩展点选择的唯一标准，后续 UI 决策不再被插槽深度预先约束。
- 负面：dsh 侧栏的上游改动（占用者契约、内部座位、依赖侧栏的插件）需要 Orkest 跟进，靠契约测试发现。
- 负面：dsh 其它插件若向侧栏内部座位注册内容，需要 Orkest 逐项决定是否承接。
- 后续行动：F001 增加侧栏替换验证项；架构文档纪律五按本 ADR 改写；ADR-0003 的其余部分（复用判定、视觉 token、Pill 视图切换、自建 Table/Tabs/DatePicker）继续有效，直到被其它 ADR 取代。

## 修订记录（F001 T014 / T021 / T029，2026-09-17）

实测环境 dsh `0.1.6-alpha.1`。证据：`packages/core-ui/tests/upstream-contract.test.ts`（6 条契约断言）、`bundle/cordis.patch.yml`、`dsh --profile orkest-f001 --dump-config`、真实 Chromium 中的实际渲染。

1. **成为唯一占用者的方式：`disabled: true`，不存在“移除”。**
   `cordis.patch.yml` 的方言**没有 `remove` 键**，只有 id 定向覆盖（`disabled` / `name` / `config` / `inject` 等）——来源：已安装 `cordis-plugin-loader` 的 `Entry.disabled` 与 `init()` 早退、以及其 patch 类型声明。
   故实现为 `- id: ui-sidebar / disabled: true`；`--dump-config` 证实该行已停用、启动无告警。
   补充约束：即使同 id 覆盖可行也不够——Orkest 竖栏会重新声明 `sidebar.settings` / `sidebar.workspaces`，若 `ui-sidebar` 仍在挂载会因“座位已声明”抛错。故停用是**必需**的，不是可选优化。

2. **§3 的座位清单不完整：`ui-sidebar` 实际声明 6 个，不是 4 个。**
   完整清单：`sidebar.settings`、`sidebar.workspaces`、`sidebar.panellist`、`sidebar.footer.action`、`sidebar.brand.mark`、`sidebar.brand.name`。
   Orkest 竖栏重新声明其中 2 个（`settings`、`workspaces`），使其占用者 `ui-settings` / `ui-workspace` 恢复；**其余 4 个未重新声明**。
   **〔2026-10-04 F033 改写，见文末「修订记录（F033 D-005）」〕** 「使 `ui-workspace` 恢复」与 §2 决策（dsh 的工作区 / 会话列表不出现在竖栏里）冲突：
   `sidebar.workspaces` 改为**只为维持嵌套 `sidebar.workspaces.directoryFlow` 座位而声明、不渲染**；alpha.2 起上游共 7 座，竖栏重声明其中 5 座。

3. **对其它 dsh 插件的影响：静默失效，不报错也不告警。**
   `slots.inject(key, cb)` 会等待该座位被声明，座位始终未声明时回调**永不执行**——无异常、无日志；`auditStartupEntries` 审计的是 loader 条目，不检查挂起的 slot inject。实测启动零告警，运行时 `[data-slot]` 列表中不存在 `sidebar.panellist` / `sidebar.footer.action`。
   **更正一处先前判断**：Jobs 与 Schedule 并**不**注册进 `sidebar.panellist`，它们注册进 `conversation.session.header.actions`，仍然可达；`dsh-cordis-client-runner` 也没有真实的 panellist 注册（仅在帮助文本的示例字符串中出现）。
   当前**唯一实际孤儿**是 `dsh-client-ui-cordis` 在 `sidebar.footer.action` 的 Cordis 状态/审批角标（另有 `ui-brand-official` 的品牌标记）。用户只能通过“它不见了”察觉；若某次运行被阻塞，没有可见入口解释原因。

4. **结论（v0.1 接受，非交付缺陷）**
   - FR-004 只要求竖栏保留**设置入口**与 **dsh 原生会话入口**，两者均已保留并经浏览器实测可达；故本项不构成规格违反。
   - 最终一级导航与会话入口由「设计稿优化」需求定稿；届时若需要 Cordis 角标，需由 Orkest 重新声明 `sidebar.footer.action`（实现路径已明确）。
   - 已知限制登记于 F001 `spec.md` §6 AC-012 与 `design.md` §0。

5. **契约测试**：`sidebar` 的 single/root 占用者契约、`main` keyed + 保留 key、`ctx.layout.selectPanel` 拒绝未注册 key、`ui-sidebar` 六个内部座位、`Agent` 与 `ctx.agents.register` 均由 `packages/core-ui/tests/upstream-contract.test.ts` 覆盖；扩展点缺失时会 fail-loud（以临时改名反证）。卸载后恢复原侧栏见 `dispose.test.ts`。

## 修订记录（D-02 / D-06 / D-08，2026-09-18）

1. **dsh 原生会话入口的语义定稿。** §2 保留的那个 dsh 原生会话入口，对 Orkest 自己写入的会话
   （ADR-0009 §3 路径①）按以下口径：**可读**——轨迹复盘与兜底调试都走它；**接管后可写**——
   Orkest 注册活跃 agent 后，在该入口发消息经 `Agent.followup` → Dispatch，不绕过派工治理；
   **未接管时明确失败**——Orkest 持写所有权使 stock resume 报错，而不是静默用模型接管。
   机制与源码依据见 ADR-0009「修订记录（D-02 / D-06 源码复核）」。

2. **§3 的座位决议落到基线设计稿需求（F006）。** 「修订记录（F001 T014 / T021 / T029）」第 3 条
   记录的唯一实际孤儿（`dsh-client-ui-cordis` 在 `sidebar.footer.action` 的 Cordis 状态/审批
   角标）**必须由 Orkest 竖栏重新声明该座位**接回——静默失效是最坏的失败模式（某次运行被阻塞
   时没有可见入口解释原因）。剩余三个座位（`sidebar.panellist`、`sidebar.brand.mark`、
   `sidebar.brand.name`）明确放弃并在设计稿中记录原因。此项是 F006 的交付内容，PRD §7 已为
   F006 设定时间约束。


## 修订记录（ADR-0010，2026-09-19）

1. **`sidebar.panellist` 的放弃决议作废。** 上一条修订记录第 2 条把 `sidebar.panellist` 列入
   「明确放弃」的三个座位，现改为**由 Orkest 竖栏重新声明**。理由：该座位是 dsh 原生的「竖栏面板
   图标列表」（`kind: 'list'`，owner `SidebarPanelIconOwnerProps`），放弃它等于插件没有标准方式
   往竖栏加入口，能力面只能由 Core 硬编码，与 ADR-0010 决策 1（插件拥有自己视图的渲染）冲突。
   完整论证与替代方案见 ADR-0010 决策 5。
   `sidebar.brand.mark` / `sidebar.brand.name` **维持放弃**，原因仍记入基线设计稿（F006）。

2. **设置面新增一个替换点。** 为达成设计稿的全屏设置页（dsh 原生设置壳 `ui-settings-general`
   把设置渲染为 dialog），Orkest 采用与 `ui-sidebar` 相同的手法：patch 停用该 row，由 Orkest
   重新声明它声明过的六个 `settings.*` 座位，并把设置作为 `main` keyed panel 全屏渲染。
   决策、座位清单、分组规则与代价见 ADR-0010 决策 8。

   **本 ADR 的「负面后果」相应扩大**：Orkest 跟随的上游座位清单从 6 个（sidebar）变为 12 个
   （sidebar + settings），契约测试与升级成本同步增加。这是达成设计稿布局的已知代价，不是缺陷。

## 修订记录（F033 D-005，2026-10-04）

实测环境 dsh `0.1.6-alpha.2`（客户端包统一升级见 ADR-0004 修订记录 2026-10-04）。证据：`packages/core-ui/tests/upstream-contract.test.ts`（逐座集合相等）、
`packages/core-ui/tests/dispose.test.ts`、`e2e/rail.spec.ts`（含反证：去掉 `sidebar.workspaces` 声明后会话首页的工作区选择不再打开目录选择器）。

1. **`ui-sidebar` alpha.2 声明 7 座**：在上一份清单之外新增 `sidebar.toggle.badge`（`ui-settings-general` 的更新角标）。
2. **竖栏重声明 5 座并各有落点**：`sidebar.settings`（竖栏底部，竖栏形态，Q-003）、`sidebar.panellist`（插件区，逐面板 `only` 渲染，
   排除 Orkest 自己的工作面，无图标条目的面板给带名字的兜底按钮）、`sidebar.footer.action`（竖栏底部，接回 Cordis 角标，兑现 D-02 修订）、
   `sidebar.toggle.badge`（竖栏底部；上游只在收起态渲染，Orkest 竖栏恒为收起，直接渲染）、`sidebar.workspaces`（**只声明不渲染**）。
   `sidebar.brand.mark` / `.name` 维持放弃（ADR-0010 决策 5）。
3. **`sidebar.workspaces` 声明不渲染的理由**：渲染它会把 dsh 工作区浏览器（「工作区」「暂无会话」）放进竖栏，违反 §2；撤掉声明则嵌套座位
   `sidebar.workspaces.directoryFlow` 不存在，directory-picker 的注册静默失效，会话首页「添加工作区」随之消失（静默失效 #4 的同类）。
   这偏离上游「声明即渲染」的 RendersCheck 规范，由注释与上述测试锁定；`CLAUDE.md` 静默失效清单登记一行。
4. **契约测试改为集合相等**：上游新增、改名或改 kind 任一座位即红，不再只检查「仍包含」。

## 修订记录（F011 会话工作面，2026-10-12）

实测环境 dsh `0.2.1-alpha.1`。证据：`packages/core-ui/tests/rail-model.test.ts`、`e2e/rail.spec.ts`、`e2e/threads-native.spec.ts`、`spikes/threads-native-probe/README.md`。

1. **竖栏「会话」不再切到 dsh 会话页**，改为切到 Orkest 会话面（`orkest-workbench` 面板的第二个工作面，与任务面并列；工作面状态不持久化，启动仍落在任务面）。会话面左栏三个分类：独立、任务（Orkest Room）与 dsh（dsh 原生会话）。用户 2026-10-11 立项裁决（F011 spec §0）。
2. **§2「竖栏保留 dsh 原生会话入口」的落点改为会话面的 dsh 分类**：列表（成员会话按 Core 执行引用清单排除，静默失效清单登记）、在会话面右侧嵌入带输入框的原生对话视图（座位 `orkest.threads.native`），并保留「在 dsh 会话页打开」兜底入口（`uiWorkspace.openSession`）。§2「dsh 的工作区 / 会话列表不出现在竖栏里」不变——列表在会话面左栏，由 Orkest 自己渲染，不使用上游 `WorkspaceBrowser`（其文案含「工作区」，违反布局契约负向断言）。
3. **「修订记录（D-02 / D-06 / D-08）」第 1 条（原生入口对 Orkest 写入会话的口径）不变**；dsh 分类不列也不打开成员会话，成员会话只经任务的会话 tab 与轨迹副栏查看。
4. **`sidebar.workspaces` 仍只声明不渲染**（「修订记录（F033 D-005）」第 3 条不变）；其守护用例改经 dsh 分类「在 dsh 会话页打开」→ 空白会话首页工作区菜单「Add workspace…」验证嵌套 `directoryFlow` 座位存在。

## 修订记录（F056 Web 全站样式、交互与实装一致性，2026-12-15）

实测环境 dsh `0.2.2-rc.5`。证据：`e2e/workbench-scope.spec.ts`、`e2e/workbench-layout.spec.ts`、`e2e/workbench-room.spec.ts`、`e2e/workbench-delivery.spec.ts`、`e2e/workbench-utilities.spec.ts`、`e2e/task-resume.spec.ts`、`ui/tests/v1.0/layout-contract.json`。

1. **一级竖栏三分组并恢复「工作台 · 暂未开放」首位占位**：`primary`（工作台 / 任务 / 会话 / 项目）、`planned`（自动化 / 记忆 / 能力）、`system`（运行时 / 统计）；工作台实装与默认工作台启动归 F058，F056 期间普通启动仍默认落在任务面新建页、不自动选中首条。
2. **三栏布局升级为净宽驱动三模式（`standard` / `inspect` / `focus`）**：默认 `standard` 模式收起右侧副栏，仅在净宽 ≥ 940px 且用户切到 `inspect` 模式时并排展开；净宽 < 680px 时左栏回退为抽屉，保证窄窗（390×844）输入区净宽 ≥ 240px。
3. **任务与项目页签升级**：任务内 `acceptance` 页签展示名更新为「验证」（保留 `data-tab="acceptance"` 深链锚点）；项目面首位新增默认「概览」页签（`data-project-tab="overview"`），集中呈现本项目单一「验收」列表，文件与设置仍可直达并返回。
4. **v1.0 基线布局契约偏差登记**：上述三处 v2.0 升级（`rail.order`、`rail.gap`、`task.tabs`、`project.tabs`）已作为产品侧经裁决的差异登记于 `ui/tests/v1.0/layout-contract.json` `deviations`，既有深链与 v1.0 静态基线检验均不受影响。
