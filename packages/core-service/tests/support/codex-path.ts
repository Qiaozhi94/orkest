import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

/** 仅供重登单测自动发现。文件随 coreFixture 清理，登录仍由用例内的执行器替身处理。 */
export function useCodexPath(t: TestContext, root: string): string {
  const file = join(root, 'codex')
  writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o700, flag: 'wx' })
  const previous = process.env.PATH
  process.env.PATH = root
  t.after(() => {
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
  })
  return file
}
