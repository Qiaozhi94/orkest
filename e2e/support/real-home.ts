/**
 * F041 真实 provider 用例的隔离 home（用户 2026-11-10 决定 (a)）：**必须是测试文件的第一个 import**——在 `dsh.ts` 读 `DSH_HOME` 之前，
 * 有真实 key（`OPENDESIGN_GO_API_KEY`，由 scratchpad 的 with-opendesign-key.sh 只放进环境）时：
 * - 在 `ORKEST_REAL_HOME_ROOT`（缺省系统临时目录）下 mkdtemp 一个**本次专用**的 `DSH_HOME`，设进 `process.env.DSH_HOME`；
 * - 把 key 写进它的 `.credentials.yaml`（`version: 1` + `refs`，0600）——dsh `ctx.subprocess` 会从成员进程环境里清掉名字像凭据的变量，
 *   成员只能从凭据文件取 key（design §2.3 开发中修订）；
 * - {@link cleanupRealHome} 删掉整个 home（调用方放进 after / finally）。
 * 不打印、不记录 key 的值。没有 key 时什么都不做，用例按 `REAL_SKIP` 跳过。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const KEY_ENV = 'OPENDESIGN_GO_API_KEY'
const key = process.env[KEY_ENV]

/** 本次专用的隔离 home；没有真实 key 时为 undefined。 */
export const REAL_HOME: string | undefined = key === undefined || key === '' ? undefined : mkdtempSync(join(process.env.ORKEST_REAL_HOME_ROOT ?? tmpdir(), 'f041-real-home-'))

if (REAL_HOME !== undefined) {
  process.env.DSH_HOME = REAL_HOME
  writeFileSync(join(REAL_HOME, '.credentials.yaml'), `version: 1\nrefs:\n  ${KEY_ENV}: ${JSON.stringify(key)}\n`, { mode: 0o600 })
}

/** 删掉本次专用的隔离 home（含凭据文件）。 */
export function cleanupRealHome(): void {
  if (REAL_HOME !== undefined) rmSync(REAL_HOME, { recursive: true, force: true })
}
