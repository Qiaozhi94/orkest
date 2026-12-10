# ADR-0003：UI 复用判定与插槽深度约束

> 2026-09-17 修订说明：ADR-0006 取消“九工作面全部属于最小产品”的前提。
>
> 2026-09-17 部分取代：§2「插槽深度约束」及“复用 dsh 外壳、优先浅插槽”的结论已被 [ADR-0007](0007-workbench-layout-follows-design.md) 取代，扩展点深度改由用户诉求决定，工作台布局以设计稿为准。本 ADR 其余部分继续有效。

日期：2026-09-16
状态：Accepted
关联规格：`docs/orkest-prd.md` §4、§5

## 背景

交互设计基线定义九个一级工作面。初期曾判断 dsh 无法承载第三方顶层导航，据此倾向自建应用外壳。

核查 dsh 源码后该判断被推翻：

- `packages/client/ui-layout/src/client/index.ts:66` 声明 `'main': { kind: 'keyed'; scope: 'root' }`，注释为「Central panel selected by sidebar entry id. The reserved `conversation` key hosts the Conversation; other keys receive no Session binding.」——任何插件均可注册新 key。
- `ctx.layout.selectPanel(panelId)` 是公开导航 API。
- `sidebar.panellist`（`kind: 'list'`）可添加侧栏入口。
- `'sidebar'` 插槽注释明示「registering here replaces the navigation column outright」，连导航列乃至 `root` 都可整体替换。

结论：Orkest 可以通过 dsh 浅插槽提供一级工作面，不需要重建应用外壳。九工作面是 PersonaHub 设计基线中的参考形态，不再作为 Orkest Core 必须一次性交付的固定导航清单（见 ADR-0006）。

进一步逐面核对 dsh 既有 UI 包后，发现多数工作面已有等价实现。

## 决策

### 1. 复用优先

dsh 已有等价用户价值的，一律复用；仅在 dsh 无对应产品语义时自建。Core 只固定 Task/Room/Dispatch 及其投影；Memory、Evidence、Automation、Stats 等按能力插件立项。

### 2. 插槽深度约束（已被 ADR-0007 取代，以下保留原文备查）

能用浅插槽达成的，不替换深插槽。

新增一级工作面优先用 `main`（keyed）+ `sidebar.panellist`。替换 `sidebar` 或 `root` 需先记录新 ADR 说明浅插槽为何无法表达。

理由：替换层级越深，上游 alpha 破坏面越大；而 `main` + `panellist` 的用户可见效果与自建外壳等同。

### 3. 设计基线的三处适配

PersonaHub 设计稿中的对象归属、操作影响范围和计数规则作为重要设计输入，但必须先映射到 Orkest Core/Capability 模型；布局与信息架构已由 ADR-0007 裁决（以设计稿为准）。已确认的 dsh 适配包括：

1. `ui-primitives` 不提供 Table / Tabs / DatePicker，而基线在能力、运行时、统计三面重度依赖表格 —— 这三个组件自建。
2. 视觉 token 改用 dsh 的 `--dsw-*`（挂载于 `body`，全局自动继承）。
3. 四视图切换以 `Pill` 实现 —— dsh 无 Tabs 组件，其自身视图切换亦用 `Pill`。

## 备选方案

- **方案 A：自建完整应用外壳**。基于「dsh 无法承载顶层导航」的错误前提，已被源码推翻。代价是重建导航、布局、主题、设置壳，且与 ADR-0001 的复用原则冲突。
- **方案 B：全部塞进侧栏 tab 与 overlay**。产生碎片化的二等 UI，九工作面无法平等表达。
- **方案 C（原采纳，其中“浅插槽”部分已被 ADR-0007 取代）：浅插槽注册顶层面板 + 逐面复用判定**。

## 后果

- 正面：会话、设置和应用外壳优先复用 dsh，不重复建设。
- 正面：视觉自动与 dsh 一致，无需维护独立设计系统。
- 正面：上游破坏面限制在浅插槽契约，远小于替换 `root`。
- 负面：需自建 Table / Tabs / DatePicker 三个基础组件。
- 负面：受限于 dsh 插槽契约，某些设计细节可能需要折中；折中须记录，不得反向修改设计基线。
- 后续行动：F001（宿主可行性验证）按 ADR-0007 验证侧栏替换与 `main` 面板注册。
