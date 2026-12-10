/**
 * F033 T011（`FR-004`，静默失效清单 #3）—— Core 声明的 keyed slot 登记表。
 *
 * keyed 未命中且该 slot 尚有其它 entry 时，上游渲染空 div：Core 必须对每一种缺失态显式渲染，不得依赖 fallback
 * （ADR-0010 决策 4）。门禁 `tools/check-keyed-slots.mjs` 用本表核对两件事：
 * 1. 本表的键集合 = core-ui 源码里 `kind: 'keyed'` 的声明集合（`install.ts` 的 `MAIN_CHILDREN`）；新增 keyed 声明必须在这里登记。
 * 2. `test` 指向的单元测试对契约 `PLUGIN_CAPABILITY_STATES` 派生的每一缺失态（去掉 available）与页面自有的查询失败态，
 *    都有「以该态为实参」的断言；`model` 是产生这些显式渲染的纯模型。路径相对 core-ui 包根。
 *
 * 门禁按 AST 读本文件，只认字面量：不要改成计算值。
 */
export const KEYED_SLOTS = {
  'task.view': { model: 'src/client/views/task/plugin-view-model.ts', test: 'tests/plugin-view-host.test.ts' },
} as const
