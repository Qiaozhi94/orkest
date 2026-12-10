# v3-member-session-repaired

`../v3-member-session/` 的三个 V3 会话（none / zstd）经 F035 一次性离线修复工具 `tools/session-repair/` 修复后的代文件，入库作为不可再生的数据夹具：dsh 0.2.1 下写不出 V3、也拿不到 0.1.6 后端。

- 用途：`../../v3-fixture-upgrade.test.ts`（T011）与 `tests/journeys/f035/j2-v3-upgrade.test.ts`（J2）在 0.2.1 下读回、接管、续派。
- 来源：修复工具与生成脚本 `generate.ts` 随 F035 收口退役。要查看或重跑，检出工具最后一版：`git log -1 --format=%H -- tools/session-repair` 的父提交。
