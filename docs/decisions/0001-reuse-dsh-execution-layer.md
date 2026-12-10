# ADR-0001：执行层完全复用 dsh，不自建 agent 底座

> 2026-09-17 修订说明：
> - ADR-0006 将 Orkest 自有层收敛为不可拆 Core 与可选 Capability。
> - **ADR-0009 修订本 ADR 的执行边界**：dsh 自带的 Codex / Claude Code 子 agent 只支持一次性运行，满足不了 Room，因此执行器适配层（按协议族调用本机 CLI）由 Orkest 自己实现。“不自建 agent loop 与模型接入、不 fork dsh、不依赖 experimental”的结论不变。下文“边界”一节已按修订改写。

日期：2026-09-16
状态：Accepted
关联规格：`docs/orkest-prd.md` §3

## 背景

Orkest 要做多 agent 协同工作台。这类产品需要一套执行底座：agent loop、各 CLI adapter（Codex / Claude Code / OpenCode）、会话持久化、工具调用、凭据隔离、子 agent 派生与恢复。

参考实现 PersonaHub 自建了这一层，仅 adapter 部分即约 2,070 行，外加 Windows `.cmd` shim 解析、协议解析器、trace 归一化等边角。

DeepSeek Harness（`dsh`）已提供上述执行能力，其产品包以 MIT 发布至 npm。`packages/subagent/` 下已有 Codex、Claude Code、ACP、dsh SDK 等 provider；具体包数量与 prerelease 版本快速变化，不作为本 ADR 的稳定依据。

## 决策

Orkest 复用 dsh 作为宿主，不自建 agent loop、模型接入与工具系统。（原文“不自建 adapter、会话机制”已由 ADR-0009 修订：执行器适配层与执行会话记录由 Orkest 负责。）

Orkest 只拥有 dsh 之上的工作与协作语义：Core 的 Task、Room、Dispatch、业务绑定与投影，以及可选的 Evidence、Memory、Automation 等能力。具体组合由 ADR-0006 定义。

边界（按 ADR-0009 修订）：
- 不自建 agent loop 与模型接入：Codex、Claude Code 的推理与工具由其 CLI 提供，dsh 原生 agent 由 dsh 提供。
- 执行器适配层（驱动本机 CLI 的协议适配）与运行时由 Orkest 实现，见 ADR-0009。
- dsh 提供宿主：插件运行时、应用框架、设置、存储、会话渲染组件和兜底 agent。
- 不 fork dsh，不改其源码。
- 不依赖 `packages/experimental/*`（含 Agent Teams），官方声明正式产品不得依赖。

## 备选方案

- **方案 A：自建完整底座（PersonaHub 路线）**。优点是完全掌控、无上游风险。缺点是重复造轮子，且每接入一个新 CLI 都要写一套 adapter 与协议解析。
- **方案 B：fork dsh 后改造**。优点是可随意修改。缺点是上游迭代极快（2026-09-15 核对时已至 PR #4192），每次同步都是合并冲突赌局；且使 Orkest 从插件作者退化为分支维护者。
- **方案 C（采纳）：npm 依赖 + 插件扩展**。以公开扩展点构建，需要改变宿主行为时用 patch 分层覆盖 row，而非改源码。

## 后果

- 正面：省去 agent loop 与模型接入；dsh 原生 agent 可作为兜底执行器。（原“省去 adapter 层”的判断已由 ADR-0009 推翻。）
- 正面：Orkest 的代码集中在差异化的工作、协作与可选能力层，不被执行底座稀释。
- 负面：承担上游 alpha 破坏性变更风险，需锁版本并维护契约测试（见 ADR-0004）。
- 负面：执行层的行为边界由 dsh 决定，某些深度定制需走插件替换而非直接修改。
- 后续行动：F001（宿主可行性验证）验证插件全链路与执行器接入。
