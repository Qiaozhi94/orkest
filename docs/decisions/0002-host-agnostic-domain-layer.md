# ADR-0002：领域层保持宿主无关

> 2026-09-17 修订说明：ADR-0006 将单一 `domain` 拆为 Core domain 与可选 capability domains，并要求显式 dsh adapter/composition 层；本 ADR 的依赖方向不变。

日期：2026-09-16
状态：Accepted
关联规格：`docs/orkest-architecture.md` §2

## 背景

ADR-0001 决定执行层复用 dsh。随之而来的风险是：领域逻辑（派工状态机、证据链、验收、溯源）若直接依赖 dsh 类型与服务，将与宿主深度耦合。

两个具体后果：
1. dsh 是 `0.1.x-alpha`，官方明示会有破坏性变更。耦合越深，破坏面越大。
2. 产品路线图的后续方向包含移动端（PRD §7）。dsh 的 60 个客户端包 `platform` 均为 `web`，宿主层无移动端概念，移动端必然是独立工程。若领域逻辑与 dsh 或 UI 耦合，移动端将退化为一次重构而非增加一个前端。

同时，经核实 dsh 无「派工状态机」「独立性裁决」「不可变 Artifact revision」的对应扩展点，这些逻辑无论如何都要自写。

## 决策

Orkest 的 Core domain 与各可选 capability domain 保持宿主无关：

- 不 `import` 任何 `@deepseek-ai/dsh-*` 包。
- 不 `import` 任何 UI 类型或 React。
- 通过自身定义的 port 描述 Task/Room/Dispatch 对执行、存储、时钟和事件的需求；dsh adapter 是这些 port 的实现，不放进 domain。

面向 dsh 的 adapter/transport 包不得 import UI 类型，但可以依赖 dsh。桌面端优先复用 dsh Remote/Gateway；未来移动端 API 作为 application contract adapter 单独设计，不再预设一个强制中央 `packages/api`。

UI 层只渲染、不做业务判断；Core 判断进入 Core domain，可选能力判断留在各自 capability domain，不能回流成一个大而全 `domain` 包。

## 备选方案

- **方案 A：领域层直接用 dsh 类型与服务**。优点是写起来快，少一层接口。缺点是上游变更直接击穿业务逻辑；移动端无路可走。
- **方案 B：完全抽象，连存储后端也自建**。优点是理论最纯。缺点是放弃 dsh `ctx.storage.domain` data form 与既有 backend 的现成能力，与 ADR-0001 的复用原则冲突，属过度设计。
- **方案 C（采纳）：领域逻辑宿主无关，基础设施（存储、执行）经接口注入**。ADR-0006 进一步将领域层拆为不可拆 Core domain 与可选 capability domains。

## 后果

- 正面：移动端始终只是「增加一个前端」。
- 正面：上游破坏性变更被隔离在 provider 实现层，不扩散至业务逻辑。
- 正面：领域层可独立测试，无需启动 dsh。
- 负面：多一层接口定义与适配代码。
- 负面：需要检视强制执行，否则容易在赶进度时被绕过。
- 后续行动：在检视清单中加入「`domain` 的 import 列表」检查项；后续可加自动门禁。
