# `@qiaozhi/orkest-runner-local`

F002 的**本机运行时**（T006 / T007 / T007b / T008）：CLI 探测 + `ctx.subprocess` 薄适配。

## 一句话边界

**CLI 探测留在本包，进程一律经 dsh 的 `ctx.subprocess` seam——本包没有任何 spawn 代码。**

自己 `child_process.spawn` 会同时堵死两件事：`subprocess-ssh` 那条「换 provider 即远程」的
免费路径（ADR-0009 修订记录 P-SUBPROC），以及 `terminate()` 作用于 **managed range** 的
进程树回收语义（design §2 职责表说「现在破了以后补不回来」）。这条由
`tests/process.test.ts` 最后一个用例以结构断言守着（扫描 `src/**` 的 `node:child_process` 导入）。

| 职责 | 归属 |
|---|---|
| spawn / kill / 进程树回收 / 有界输出捕获 / 可执行文件查找 | `ctx.subprocess`（provider） |
| 行分隔解码、`{exitCode}` 归一、dispose 收尾 | 本包（`process.ts` / `lines.ts`） |
| CLI 路径 / 版本 / 显式告警 | 本包（`detect.ts` / `version.ts`） |
| 探测结论 → 契约形状（`AdapterProbe` / `AdapterRuntimeInfo` / 失败分类） | 本包（`contract-bridge.ts`） |

## 对外面

- Cordis 插件：`name` / `inject = ['subprocess']` / `apply(ctx, config?)`；服务 `ctx.orkestRunner`
  （`LocalRunner`），卸载时经 `ctx.effect` 调 `disposeAll()`，不留孤儿进程。
- 不依赖 Cordis 的工厂：`createLocalRunner(subprocess, options?)`，供测试与库内复用。
- `Config`：`runtimeId` / `cliPaths`（每个 executorId 的绝对路径，探测优先级最高）/ `defaultTimeoutMs`。
- `tools`：`detect()`（路径 / 版本 / `versionWarning`）、`run()`（有界运行：stdout 行 + stderr +
  `timedOut` + `truncated`）、`spawn()`（常驻协议进程，行流即时、可写 stdin）。

## 已知偏差（相对冻结 API，均为追加或如实记录，不改变调用方式）

1. `ManagedProcess.pid` 恒为 `undefined`：`SubprocessHandle` **不上报 pid**（探针实测键集合为
   `stdin/stdout/stderr/control/collected/done/terminate/terminateForHostExit/waitForExit`）。
   需要 pid 的调用方请让被测进程自报——测试就是这么做的，结论因此自带「跑在哪台机器」的证据。
2. `ManagedProcess.endStdin()` 是追加成员：冻结面没有 EOF 通道，而 `run({ stdinLines })` 必须能
   关掉 stdin（否则 `stdin.on('end')` 型 CLI 会挂到超时）。
3. `SubprocessSpawnOptionsLike.graceMs` 是必填：seam 明示「applies no defaults」；公开面
   `SpawnSpec.graceMs?` 仍可选，默认值由 `spawnManaged` 补齐。
4. `AdapterRuntimeInfoWithWarning` 是追加形状：契约的 `AdapterRuntimeInfo` 没有版本告警位，
   而 NFR-005 要求版本过低必须显式告警（不得静默），故以追加字段承载。

## 凭据纪律（DR-002 / NFR-003）

不读、不复制任何 CLI 凭据文件（`~/.codex/auth.json`、`~/.claude/.credentials.json` …）；API key
只经 `SpawnSpec.env` 显式注入（seam 的 scrub 只挡隐式继承，显式传入是调用方的选择）。
`tests/credentials.test.ts` 用仓库扫描锁住这条：本包源码不得出现凭据文件路径或复制 API，
API 形状里不得有明文凭据字段。

## 测试

```sh
node --test "packages/runner-local/tests/*.test.ts"
```

- `process.test.ts`：AC-010 / NFR-001（即时行流、terminate 后限时退出、外部 SIGKILL、握手超时、
  孙进程回收、utf8 跨 chunk、`node:child_process` 结构断言）。
- `detect.test.ts`：AC-008 / US-005（路径 / 版本 / 缺 CLI 离线且不影响另一侧 / 版本告警 /
  `run()` 的行与截断）。
- `upstream-contract.test.ts`：T007b / IR-002（seam 三条契约 fail-loud + 真实 provider 满足
  `SubprocessRuntimeLike`）。
- `credentials.test.ts`：AC-011 / DR-002（仓库扫描 + env 注入正例）。

全部用例只起本机 `node` 进程，不消耗任何模型额度。
