---
topics: [decisions, adr, index]
doc_kind: guide
created: 2026-09-18
updated: 2026-12-23
---

# ADR 索引

本目录存放长期决策记录（ADR）。编号跨大版本连续递增，不按版本重新编号。

**编号规则**：编号一经分配即不重用。ADR 被废止时，编号随之退休——不重新编号
（已有文档可能按编号引用），也不把该编号分配给新决策。

| 编号 | 标题 | 状态 |
|---|---|---|
| [0001](0001-reuse-dsh-execution-layer.md) | 执行层完全复用 dsh，不自建 agent 底座 | Accepted |
| [0002](0002-host-agnostic-domain-layer.md) | 领域层保持宿主无关 | Accepted |
| [0003](0003-ui-reuse-and-slot-depth.md) | UI 复用判定与插槽深度约束 | Accepted |
| [0004](0004-upstream-dependency-management.md) | 上游依赖管理 | Accepted |
| ~~0005~~ | **已废止并移除**（2026-09-18，编号退休） | Retired |
| [0006](0006-orkest-core-and-capability-composition.md) | Orkest Core 与组合式能力插件 | Accepted |
| [0007](0007-workbench-layout-follows-design.md) | 工作台布局以设计稿为准，替换 dsh 侧栏 | Accepted |
| [0008](0008-coordinator-and-dispatch.md) | Coordinator 与派工模型 | Accepted（§1/§3 触发方式由 0011 取代；§4 模式划分由 0013 取代） |
| [0009](0009-executor-adapters-and-runtimes.md) | 执行器适配层与运行时 | Accepted |
| [0010](0010-plugin-ui-contribution-model.md) | 插件 UI 贡献模型与设置面归属 | Accepted |
| [0011](0011-member-handoff-and-on-demand-coordinator.md) | 成员 handoff 与按需协调者 | Accepted |
| [0012](0012-disable-claude-code-cross-session-messaging.md) | Claude 成员禁用 Claude Code 跨会话通信 | Accepted |
| [0013](0013-work-orchestration-behaviors-and-graphs.md) | 工作编排：原语、行为与行为组合 | Accepted |
| [0014](0014-plugin-device-auth-proxy.md) | 插件自开监听端口做设备认证代理，并代为注入 dsh cookie | Superseded（由 0015 取代） |
| [0015](0015-orkest-go-fork-dsh-go-and-dsh-remote.md) | orkest-go 以分叉 dsh-go 为底座，经 dsh-remote 自建中继连接 Host | Accepted |
| [0016](0016-cross-agent-orchestration.md) | 跨 Agent 协作与调度 | Proposed |
| [0017](0017-external-delegation.md) | 外部应用委托与长期目标的执行边界 | Proposed |

> 0005 曾记录一份交互来源参考的第三方许可处置；处置完成后该记录整体移除，
> 编号 0005 自此退休，不得重用。
