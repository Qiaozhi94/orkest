# 贡献指南

欢迎提交 Issue 与 Pull Request。在提交变更前，请确认本机环境与统一门禁全部通过。

## 环境要求

- **Node.js**：`>= 24.9.0`（以根目录 `.nvmrc` 为准）
- **包管理**：`pnpm`（精确版本见根 `package.json` 的 `packageManager`）

## 本地开发与验证

```sh
pnpm install --frozen-lockfile
npm run verify
```

`npm run verify` 是与 CI 对齐的唯一验证入口，包含：

- 密钥与隐私扫描（`check:secrets`）
- 文档链接、文件行数、插件隔离、存储兼容性、Slot 声明、dsh 版本钉住门禁
- Lint（`oxlint`）、构建（client / core-service / artifact / evidence / notify）、类型检查（`tsc --noEmit`）
- 全包单元测试与集成旅程测试

## 架构红线

1. **包边界**：插件之间不得互相 value-import 内部实现（`npm run check:plugin-imports` 守门）。
2. **进程抽象**：执行器与本机 runner 一律经宿主 `ctx.subprocess` 启动子进程，不得直接 `child_process.spawn`。
3. **存储向后兼容**：Storage domain 新增字段必须为 optional（`npm run check:storage-optional` 守门）。
4. **生产代码体积**：`packages/*/src/**` 单文件硬上限 350 行（`npm run check:file-limits` 守门）。

## 提交规范

使用 Conventional Commits（如 `feat(core-ui): ...`、`fix(executor-codex): ...`、`docs: ...`），提交前请确保本地 `npm run verify` 全绿。
