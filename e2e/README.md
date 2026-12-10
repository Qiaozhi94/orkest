# 浏览器 E2E（F003 Phase 4）

真实 dsh + 真实 executor-shared / Core 三件 + 真实浏览器（Playwright Chromium），执行器换成
`support/fake-executor/` 的替身（不拉进程、不花 CLI 额度，行为由提示词里的 `[approval]` / `[hold]` /
`[long]` / `[fail]` 标记决定）。每个 spec 文件起一个 dsh，storage 与 session 根目录指到临时目录，
不碰本机 `~/.dsh` 下的真实记录。

## 运行

```sh
pnpm run build:core-service && pnpm run build:artifact && pnpm run build:evidence && pnpm run build:notify && pnpm run build:client   # 浏览器半边要先构建（F015 起含 Artifact 插件，F016 Evidence、F020 通知插件同理）
ORKEST_E2E=1 pnpm run test:e2e                         # 默认跳过；ci:local 会开启
```

- `DSH_BIN`：dsh 的 `bin.js`，缺省由钉住版本推出 `~/projects/deepseek-harness-<orkest.dsh.version 的主.次.修订>/apps/cli/lib/bin.js`（F052 起为 `~/projects/deepseek-harness-0.2.2`，本机 `0.2.2-rc.5` 的独立工作树；0.2.1 工作树与共享镜像 `~/projects/deepseek-harness`（0.1.6）都不原地快进）；起实例前断言 dsh 与 cordis 版本等于钉住值，不一致即失败（F052 FR-003）。Core 以 bundle 层装入 e2e profile（顺序 base → web-app → `@qiaozhi/orkest-core`），overlay 只补执行器、行配置与数据根（F035 T017）。
- `DSH_HOME`（F035 FR-009，**开发与测试一律设**）：dsh 的 home，缺省 `~/.dsh`。profile 的创建、链接、启动都落在它下面；同一 home 下第一个启动的 profile 会消费全局 `settings.yaml` 的一次性导入（0.2.1），所以用 `DSH_HOME=$(mktemp -d)` 隔离。隔离 home 首次启动时 harness 自动确认 dsh 的测试声明框。缺少 `DEEPSEEK_API_KEY` 时用占位凭据和本地占位地址走内置模型目录，免去 API key 引导和公网目录请求。`dsh-home-isolation.spec.ts` 锁定日用 home 的隔离。
- `TMPDIR`：**不要设成很长的路径**（如会话 scratchpad 的深层目录）。zcode 在 `TMPDIR` 下建 Unix socket（`znr-<uuid>.sock`），路径超过 108 字节时 `listen EINVAL`、进程一启动就退出，zcode 冒烟成片失败（BUG-20261010003；失败原因里会带 stderr 尾部与「请缩短 TMPDIR」提示）。隔离只需 `DSH_HOME`，`TMPDIR` 保持系统缺省即可。
- `ORKEST_E2E_PROFILE`：profile 名，缺省 `orkest-e2e`。harness 每次运行都用 `dsh plugin add` 把它 link 到
  **当前检出**，并在 `dsh.profile.bundles` 里补上 `@deepseek-ai/dsh-web-app`（Web 服务在那个 bundle 里）。
- `ORKEST_DSH_REMOTE_DIR`（F044 T056）：自维护 ds-harness-remote 分叉的检出，缺省 `~/projects/ds-harness-remote`。`tests/smoke/f044-remote-client.test.ts` 从这里起自建中继服务端（`apps/server/dist`）、把 Host 插件（`packages/plugin`）链进独立 profile（`<profile>-r`）、用分叉里的类拼无浏览器客户端；须先在该检出 `pnpm -r build`，且带 ORKEST PATCH 1（白名单放行 `orkest*`）。未构建 / 不带补丁 / 源码比 dist 新时该冒烟跳过并写明原因。
- `ORKEST_E2E_KEEP_LOG=1`：结束时打印 dsh 日志（token 已脱敏）。
- `ORKEST_E2E_KEEP_ROOT=1`：结束时不删本实例的数据根（派工记录、会话日志），路径以 `[e2e-diag] 保留数据根` 打出；派工以 failed / cancelled 结束时 `waitTerminal` 总会打一行 `[e2e-diag]` 带失败码（BUG-20261122005）。

## 为什么不进 bundle

这些 row（executor-shared、core-storage、core-service、替身执行器）由 `support/dsh.ts` 生成的 `--patch`
overlay 挂上；`bundle/cordis.patch.yml` 的正式 row 由 T028 负责，替身执行器永远不进 bundle。
