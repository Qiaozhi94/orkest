/**
 * F055-CODE-015 回归测试：
 * 停用 CLI 家族后经 editPath 修改可执行文件路径，立即与跨重启后均必须保持 disabled 并持续拒派，
 * 只有显式启用（toggleFamily enabled: true）才解除停用。
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { createLocalPathVerifier } from '../src/cli-path-verifier.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-015：修改停用 CLI 路径不得重新启用派工', () => {
  it('停用 Codex 后编辑路径，立即与重启后均保持 disabled 且拒派，显式启用后才放行', async () => {
    const f = await coreFixture()
    const dir = mkdtempSync(join(tmpdir(), 'orkest-code015-'))
    try {
      const bin = join(dir, 'codex-new')
      writeFileSync(bin, '#!/bin/sh\necho "1.0.0"\n', 'utf8')
      chmodSync(bin, 0o755)
      const now = () => '2026-12-20T21:00:00.000Z'

      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex'],
        initialAccounts: [{ familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '主号' }],
        pathVerifier: createLocalPathVerifier(),
      })
      await svc.bootstrap()

      const disabled = await svc.toggleFamily({ familyId: 'codex', enabled: false })
      assert.equal(disabled.ok, true)
      assert.equal(disabled.family?.state, 'disabled')
      assert.equal(svc.admission.checkSync('codex').allowed, false)

      const verified = await svc.verifyPath({ runtimeId: 'local', familyId: 'codex', mode: 'manual', path: bin })
      assert.equal(verified.ok, true)

      const edited = await svc.editPath({
        opId: 'op-edit-disabled-codex',
        runtimeId: 'local',
        familyId: 'codex',
        mode: 'manual',
        path: bin,
        fileIdentity: verified.fileIdentity,
        expectedRevision: disabled.family!.revision,
        verificationToken: verified.token!,
      })
      assert.equal(edited.ok, true)
      assert.equal(edited.family?.state, 'disabled', '编辑停用家族的路径绝不可将其改回 attached')
      assert.equal(svc.admission.checkSync('codex').allowed, false, '改路径后必须保持禁派')

      // 模拟重启
      const restarted = createCliLifecycleService({ store: f.store, now, runtimeId: 'local' })
      const boot = await restarted.bootstrap()
      assert.equal(boot.status, 'ready')
      assert.equal(f.store.get('cli_lifecycle', 'codex')?.state, 'disabled')
      assert.equal(restarted.admission.checkSync('codex').allowed, false, '重启后仍保持禁派')

      // 显式启用才解除停用
      const enabled = await restarted.toggleFamily({ familyId: 'codex', enabled: true })
      assert.equal(enabled.ok, true)
      assert.equal(enabled.family?.state, 'attached')
      assert.equal(restarted.admission.checkSync('codex').allowed, true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      await f.close()
    }
  })
})
