# Orkest

基于 DeepSeek Harness（`dsh`）的多 agent 协作工作台：以不可拆的 `@qiaozhi/orkest-core` 提供 Task、Room、Dispatch、Coordinator 与执行器 / 运行时契约，Codex、Claude Code、OpenCode、zcode 等通过执行器插件接入，Artifact、Evidence、Notify 等能力以插件扩展。

## 定位与分层

Orkest 是 **dsh 的插件生态**，不是独立应用。判定口径：session 内的事交给 dsh，跨 session 的事归 Core，其余能力一律插件。

架构与设计文档：
- `docs/orkest-prd.md` — 产品需求定义
- `docs/orkest-architecture.md` — 软件架构设计
- `docs/orkest-system-design.md` — 数据模型与系统设计
- `docs/decisions/` — 架构决策记录（ADR）

## 技术栈与依赖纪律

- **宿主**：DeepSeek Harness（`dsh`），钉住版本统一定义在根 `package.json` 的 `orkest.dsh`，由 `npm run check:dsh-pins` 校验。
- **运行时**：TypeScript + Node `>= 24.9.0`（以 `.nvmrc` 为准）。
- **包管理**：pnpm workspaces（`pnpm-workspace.yaml`），安装必须使用 `pnpm install --frozen-lockfile`。
- **插件模型**：每个插件包导出 `apply(ctx)`；插件间不得互相 value-import 内部实现（`npm run check:plugin-imports`）。

## 工程约束

- **进程抽象**：`runner-local` 与所有执行器适配器不得直接 `child_process.spawn`，进程一律经 `ctx.subprocess`。
- **存储演进**：storage domain 新增字段一律 optional（`npm run check:storage-optional`），Core 记录只经 `CoreStore.put` 写入。
- **UI 扩展**：keyed slot 声明须登记在 `packages/core-ui/src/client/keyed-slots.ts`（`npm run check:keyed-slots`），Core 不依赖 slot fallback 表达能力缺失。
- **安全边界**：不复制用户 CLI 凭据文件；凭据、个人路径与内网地址不得入库（`npm run check:secrets`）。
- **单文件上限**：`packages/*/src/**` 生产源文件不超过 350 行（`npm run check:file-limits`）。

## 验证入口

提交前统一执行：

```sh
npm run verify
```
