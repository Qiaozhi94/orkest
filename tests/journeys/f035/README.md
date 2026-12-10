# F035 独立验收轨（T101–T104）

当前基线：dsh 0.1.6，9 条用例，5 条通过、4 条 todo、0 条普通失败。只增加本目录文件，不改实现、tasks 勾选或其它 Feature 测试。

## 执行

```sh
# Core 公开插件入口使用构建产物；源码修改后先重新构建。
npm run build:core-service
node --test tests/journeys/f035/*.test.ts
npx tsc --noEmit -p tsconfig.json
npx oxlint tests/journeys/f035

# 当前 Node v24.20.0 的默认隔离执行仅报告 4 个文件，未展开用例/todo。
# 用下面的补充命令核对真实用例计数与红输出；串行防止 DSH_HOME 在同一进程内相互覆盖。
node --test --test-isolation=none --test-concurrency=1 tests/journeys/f035/*.test.ts
```

所有宿主与 profile 写入均位于临时 `DSH_HOME`。CoreStore 沿用 F003 的 `coreFixture`，目标类型复用 F003 的 `Mention`；真实 Core 插件装配沿用 F007 做法。F003 的内存日志假执行器不能证明 JSONL 重开，因此这里仅替换 CLI 适配器，实际运行 executor-shared、SessionStore、JSONL 和 storage-domain。关闭重开会丢弃宿主 Context，并在同目录重新打开持久层。

## 用例清单与首次有效 RED

| 文件 / 任务 / AC | 通过用例 | todo 用例 | 承接任务与首个业务断言失败 |
|---|---|---|---|
| `j1-v4-roundtrip.test.ts` / T101 / AC-002 | 1：多轮、多工具、失败/未返回工具；真实落盘重开读回答与审批记录；接管续派后再次重开 | 1：相同完整往返，并验 V4 工具结果、关联标识、正文及错误标志 | T010：`真实读回的工具结果应为 V4 tool 消息`，actual `'user'`，expected `'tool'` |
| `j2-v3-upgrade.test.ts` / T102 / AC-003 | 2：三个旧夹具与入库修复产物逐字段核对且原文件不变；none/zstd 历史回答、轨迹、未知审批、原会话续派及重启读回 | 1：真实 0.2.1 catalog 先拒旧日志、接受候选，再运行 Core 历史迁移旅程 | T011：`历史 V3 工具结果经真实读盘迁为 V4`，actual `'user'`，expected `'tool'` |
| `j3-coordinator-config.test.ts` / T103 / AC-004 | 1：原生缺省与配置指定载体均实际调用推荐工具；临时 profile 夹具可写 | 1：公开配置校验；真实 ConfigEditor 热改、重启保持、非法写入文件/即时值不变、清空恢复原生 | T013：`Missing expected exception: 非法组合标识必须在配置写入前被拒` |
| `j4-archive-stop.test.ts` / T104 / AC-008 | 1：手动停止、另一成员继续运行、同成员原会话续派及重启接管 | 1：真实 `workspace/session-stop` 广播；异步停止结算与持久化原因、另一成员不受影响、后续执行无旧原因 | T015：`归档停止应可归因`，actual `undefined`，expected `'dsh_archive'` |

这些是支架问题修复后首次有效的行为 RED，可直接作为 tasks.md 的 `red:` 回填素材。断言不匹配上游错误文本，也不要求失败发生在编码或读盘的特定阶段。todo 整条旅程继续执行真实逻辑，未用 skip 或空函数；当前会在首个未实现断言处中断，后续升级断言尚未获得绿色证据。

## 转绿与设计交接

1. 承接任务完成后重建 Core，去掉对应 todo，再跑上面的全部命令。T020 需要四条升级旅程全部实际通过。
2. J3 的未来配置段需要真实 0.2.1 Loader / app-boot / ConfigEditor，且 Cordis 与本仓同版本。优先解析本仓依赖；否则以 `DSH_BIN` 的真实入口解析，或设置 `F035_CONFIG_RUNTIME_DIR=<可解析这些包的安装目录>`。这些入口仅用于加载模块，不启动共享检出，也不改其 profile。0.1.6 下该段尚未执行，当前 RED 来自公开 Config 的非法值校验。
3. J2 在 0.1.6 下没有 0.2.1 catalog，当前 RED 来自真实读回的结果角色；升级后才会先执行真实 catalog dry-run，然后消费入库候选，未重新生成 V3 夹具。
4. 设计交接问题：tasks §5 / design §9 计划收口删除 `tools/session-repair/`，而 J2 复用其中的纯修复核对、物理行读取和真实 catalog 加载支撑。退役前需保留或迁移这些测试支撑，否则验收测试会因导入失效而红；本次按限制未修改这些文件。**已处理（2026-10-08 收口）**：读盘支撑迁到 `v4-catalog.ts`，J2 夹具用例改为不依赖修复函数，工具已删除。
5. 旅程范围可自动测：Core 读回答/审批记录、真实 JSONL 轨迹、原会话续派、配置效果、停止结算原因。AC-008 界面文案、真实 CLI 和日用 profile 行为仍由 T019 / T024 提供证据，不能由本组假 CLI 旅程替代。
