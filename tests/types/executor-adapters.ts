/**
 * 执行器适配器的编译期对照：各执行器包按结构镜像共享层的 `ExecutorAdapter`（纪律：插件之间不 value-import），
 * 镜像一旦与共享层的冻结接口走偏，注册点要到运行时才出事。这里只用 import type 把 ACP / OpenCode 的适配器
 * 钉在共享层接口上，走偏即根 typecheck 变红。Codex / Claude Code 的同类对照在 `tests/smoke/codex.test.ts` /
 * `tests/smoke/claude.test.ts`（`let adapter: ExecutorAdapter`）。
 *
 * 不跑任何进程，也不进任何测试命令：它只在根 typecheck 里生效。
 */
import type { AcpAdapter } from '@qiaozhi/orkest-executor-acp'
import type { createOpencodeAdapter } from '@qiaozhi/orkest-executor-opencode'
import type { ExecutorAdapter } from '@qiaozhi/orkest-executor-shared'

/** `T` 必须可赋给共享层的 `ExecutorAdapter`，否则在这里报错。 */
type ConformsToExecutorAdapter<T extends ExecutorAdapter> = T

export type ExecutorAdapterConformance = [
  ConformsToExecutorAdapter<AcpAdapter>,
  ConformsToExecutorAdapter<ReturnType<typeof createOpencodeAdapter>['adapter']>,
]
