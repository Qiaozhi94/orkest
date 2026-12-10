# orkest-go 契约快照与 web 对照夹具（F044 T005）

本目录由测试生成、入库，供 orkest-go 解码与对照（F044 design §8「契约快照同步到 orkest-go」）。orkest-go 不在测试时访问本仓：它的 `tool/sync_contract.sh <commit>` 用 `git archive <commit> tests/fixtures/mobile-contract` 整目录取走，覆盖 `test/fixtures/orkest/` 并记下 commit。

内容只是假数据与字段形状：路径一律是 `/fixture/...`，id 由固定幂等键确定性派生，时间来自假时钟（2026-09-23T10:00Z 起），不含本机路径、主机名、密钥或用户数据（`mobile-contract.test.ts` 有断言）。

## 重新生成

改了契约（投影 / 门面类型、web 模型、格式化函数）后测试会变红并列出差异路径。确认是有意的变化后：

```sh
ORKEST_UPDATE_CONTRACT=1 node --test packages/core-service/tests/mobile-contract.test.ts packages/core-ui/tests/mobile-contract-web.test.ts
```

再不带变量跑一次应全绿、`git diff` 只有你预期的变化（生成是确定性的：同一份源码跑两次逐字节相同）。提交后在 orkest-go 跑一次同步与 `flutter test`。

## 文件

| 文件 | 生成者 | 内容 |
|---|---|---|
| `schema.json` | `packages/core-service/tests/mobile-contract.test.ts` | 全部契约的字段形状（JSON Schema 2020-12 子集），每个契约与它引用到的具名类型都在 `$defs` 里 |
| `contracts/<契约>.json` | 同上 | 该契约的样例值（真实门面跑固定剧情的返回值）与每个样例的必失败变体 |
| `web/*.json` | `packages/core-ui/tests/mobile-contract-web.test.ts` | web 模型与格式化函数的对照夹具 `{input, output}` |

### `schema.json` 的写法

由 TypeScript 类型检查器从**源码类型**导出（`packages/core-service/tests/support/contract-schema.ts`），必填 / 可选 / 枚举全集都取自源码，不手抄。只用到这些关键字：

- `$ref: "#/$defs/<名>"`：工作区源码里的具名对象类型（interface / 类型别名）。
- `type`：`string` / `number` / `boolean` / `array`（`items`）/ `object`（`properties` + `required`）/ `null`。
- `enum`：字符串（或数字）字面量联合的**全集**，按字典序；`const`：单个字面量（如 `ok: true`）。
- `anyOf`：联合；`x-discriminator: "<字段>"` = 每个分支该字段都是互不相同的字面量，按它选分支（如 `StartTaskResult` 的 `ok`）。可空字段是 `anyOf: [<形状>, {type: "null"}]`。
- `additionalProperties: <形状>`：`Record<string, X>`；`additionalProperties: false`：一个字段都不许有（`Record<string, never>` 的参数）。普通对象**不写** `additionalProperties`——多出的字段忽略（spec NFR-005）。
- `{}`：任意值（源码是 `unknown`）；`x-template`：模板字面量类型的原文。

`params.<服务>.<方法>` 是客户端调用的参数形状（spec IR-002）：客户端发出的字段只能是 `properties` 里的，必填的一个不能少（网关拒绝多余字段）。它们只有形状，没有样例。

`returns.<服务>.<方法>` 是同一批方法的返回形状（F044 T009）：一元方法 = 去掉 `Rejection` 的返回值，流方法 = 元素类型；orkest-go 对每个调用按它严格解码（`{ok: false, …}` 另按 `Rejection` 解码）。同样只有形状、没有样例；带样例的值契约仍以 `contracts/` 为准。

F046 T022 已把可选的 `coreFacts.profileDir` 加进 `CoreFacts`（`schema.json` 随之重生成）；`contracts/CoreFacts.json` 带与不带 `profileDir` 各一个样例，专用工作区判定夹具见 `web/host-terminal-workspace.json`（F044 T046）。

### `contracts/<契约>.json`

```json
{
  "contract": "ActionInboxEntry",
  "schema": "../schema.json#/$defs/ActionInboxEntry",
  "producer": "orkestProjection.actionInbox / watchActionInbox（数组元素）",
  "samples": [
    { "label": "waiting_approval", "value": { "code": "waiting_approval", "...": "..." },
      "mutations": { "dropRequired": ["/code", "/approvals/0/executionId"], "unknownEnum": ["/code", "/ref/kind"] } }
  ]
}
```

- `value`：门面方法的返回值原样（JSON）。orkest-go 的 DTO 严格解码必须全部通过。
- `mutations.dropRequired`：RFC 6901 指针；删掉该处的键，严格解码**必须失败**（进只读，NFR-005）。
- `mutations.unknownEnum`：把该处的字符串换成 `__orkest_unknown__`，严格解码**必须失败**。
- 两张清单只列本仓按 `schema.json` 验证过「确实失败」的变体，可逐条回放。

## web 对照夹具（`web/`）

用 web 模型与格式化函数的**真实实现**跑一组输入导出（`packages/core-ui/tests/mobile-contract-web-cases.ts`），orkest-go 的同名 Dart 实现对它们逐例一致。每个文件：

```json
{ "timeZone": "Asia/Shanghai", "now": 1790157600000, "model": "taskRailModel(rows, view)", "source": "packages/core-ui/src/client/...",
  "cases": [ { "name": "…", "input": { "…": "…" }, "output": { "…": "…" } } ] }
```

- 时区固定 `Asia/Shanghai`：格式化里的 `HH:MM`、`M/D` 按它算，Dart 侧测试须用同一时区。
- `now`（毫秒）：夹具的「现在」，2026-09-23T10:00Z。web 实现里缺省取 `Date.now()` 的地方（会话面归档视图的副行）同样按它算。
- 输入里的 `Set` 一律写成字符串数组：成员会话清单是 `{state: "ready", ids: [...], covered?: [...]}` 或 `{state: "unknown", reason?: "..."}`。
- 一个文件里有多个函数时，`input.fn` 写明调用哪个；`output` 是返回值的 JSON（`undefined` 写成 `null`）。输入里写成 `null` 的可选参数（如 `workspaces`、`profileDir`）表示调用时缺省。
- 输入里的 `TaskListRow` / `RoomListRow` 是合法的契约值（按 `schema.json` 校验过），用同一个 DTO 解码。

| 文件 | 函数 | 覆盖 |
|---|---|---|
| `task-rail.json` | `taskRailModel` | 置顶 → 按项目 → 未归属项目、两种排序（同值按 id）、无项目时「任务」节、归档视图计数与空态（AC-018） |
| `thread-rail.json` | `threadRailModel` + `roomCountsOf` | 「独立 / 任务」归属与计数、置顶常驻（含 dsh 的 `pinnedSessionIds`）、按项目分节、两种排序（含 dsh 会话与缺创建时间排末尾）、本机搜索不含已归档、归档视图四种原因、清单读取中 / 失败不列 dsh 会话（AC-018 / AC-020） |
| `native-model.json` | `nativeOpenable` / `nativeRowsOf` / `nativeSearchRowsOf` / `nativeNoticeOf` | 成员会话、子代理、清单请求之后新出现的会话（`covered`）、空白会话只在选中时列出、已归档、搜索、工作目录末段、清单未知 / 读取中 / 失败与说明行（AC-020；专用工作区见下一行） |
| `host-terminal-workspace.json` | `hostTerminalPathOf` / `isHostTerminalSession`，及带 `profileDir` 的 `nativeRowsOf` / `nativeSearchRowsOf` / `threadRailModel` | 主机终端专用工作区 `<profileDir>/orkest/host-terminal`（F046 FR-006）：按所在工作区判、不在工作区时按 `cwd`、末尾 `/` 不计、前缀相同不算；`profileDir` 缺省恒为 false（一个都不排除）；工作区基线未到（输入 `workspaces: null`）只按 `cwd` 判；列表与搜索排除专用工作区会话（AC-020、Q-029，F044 T046） |
| `row-menu.json` | `rowMenuOf` / `pinnedToggleOf` / `rowControlsOf` / `restorePlanOf` | 任务行菜单条目、顺序、置灰与归属文案、归档 / 恢复；会话行控件（已结束可归档、dsh 置顶能力缺席置灰、归档视图只给恢复）；四种原因的恢复计划与找不到所属任务（AC-022） |
| `format.json` | `quotaOf` / `elapsedText` / `agoText` | 未加载、离线 · 原因、状态未知、读不出（`—`，带 / 不带原因）、无窗口 `∞`、当天 `HH:MM` 与跨天 `M/D HH:MM` 重置、打满、观测窗口；耗时与相对时间的边界（AC-021 / UX-006） |
