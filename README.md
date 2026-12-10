# Orkest

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/orkest-banner-dark.svg" />
  <img alt="Orkest — Parallel coding agents. One score." src="assets/brand/orkest-banner-light.svg" width="100%" />
</picture>

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的多 agent 协作工作台：以任务为单位，把本机的 Codex、Claude Code、OpenCode、zcode 与 dsh 原生成员放进同一个 Room 协作推进工作。

## 定位

Orkest 是 **dsh 的插件生态**，不做重复的 agent loop 与模型接入。dsh 提供宿主（插件运行时、应用框架、设置、存储、会话渲染、兜底 agent），各 coding CLI 负责自身推理与工具执行。Orkest 负责把多执行器的工作组织成可持续推进的协作流：

**Task 是工作单位，Room 是协作单位，Dispatch 是派工意图，Coordinator 负责协调，执行器驱动本机 CLI，能力插件按需组合。**

```text
┌──────────────────────────────────────────────────┐
│  可选能力：Artifact / Evidence / Notify / …       │ ← Orkest 插件
├──────────────────────────────────────────────────┤
│  工作与协作：Task / Room / Dispatch /             │ ← Orkest Core
│  Coordinator / 执行器与运行时契约 / dsh 原生成员   │
├────────────────────────┬─────────────────────────┤
│  执行器插件：Codex /     │  宿主：dsh               │
│  Claude / OpenCode / … │  应用框架、设置、存储      │
├────────────────────────┴─────────────────────────┤
│  运行时：本机 runner → 本机 CLI / dsh 子进程       │
└──────────────────────────────────────────────────┘
```

## Core + 插件组合

- `@qiaozhi/orkest-core`：最小受支持组合，包含 `core-storage`、`core-service`、`core-ui`、执行器共享层（`runner-local` / `executor-shared`）与 dsh 原生成员执行器（`executor-dsh-native`）。
- 执行器插件：`executor-codex`、`executor-claude-code`、`executor-opencode`、`executor-zcode`、`executor-agy`。
- 能力插件：`artifact`（交付件与工作区快照）、`evidence`（独立验收与证据链）、`notify`（外部通知）。
- `@qiaozhi/orkest-full`：规划中的完整组合。

判定口径：session 内的事交给 dsh，跨 session 的事归 Core，其余能力一律插件。

## 本地构建与验证

前置要求：Node.js `>= 24.9.0`（见 `.nvmrc`）与 `pnpm`（见 `package.json` 的 `packageManager`）。

```sh
pnpm install --frozen-lockfile
npm run verify
```

目标安装方式（npm 发布后）：

```sh
dsh plugin --profile orkest add @qiaozhi/orkest-core
dsh --profile orkest web
```

## 仓库结构

- `bundle/` — Core / Full bundle 清单与 `cordis.patch.yml`
- `packages/*` — Core、执行器适配器、能力插件与共享库包；组合规则见 [ADR-0006](docs/decisions/0006-orkest-core-and-capability-composition.md)
- `build/` — 客户端构建与 typert 协议构建脚本
- `tests/` & `e2e/` — 旅程集成测试、冒烟测试与端到端测试
- `tools/` — 仓库质量与安全门禁脚本
- `docs/` — [产品 PRD](docs/orkest-prd.md)、[软件架构](docs/orkest-architecture.md)、[系统设计](docs/orkest-system-design.md) 与架构决策记录（`docs/decisions/`）

## 上游说明

dsh 当前处于 developer preview（`0.2.x`），官方明示存在破坏性变更。上游版本钉住值维护在根 `package.json` 的 `orkest.dsh`，由 `npm run check:dsh-pins` 守门。

## 参与贡献与安全

- 贡献流程与工程约束见 [CONTRIBUTING.md](CONTRIBUTING.md)
- 漏洞报告与安全原则见 [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
