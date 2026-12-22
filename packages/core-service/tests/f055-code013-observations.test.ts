/**
 * F055-CODE-013 回归测试：
 * 1. 账号观测填充已上报邮箱与脱敏本地端点（剥离 userinfo/query/fragment）；
 * 2. 主机级与两个不同项目的只读 Skill 观测清晰区分 scope 与 projectId；
 * 3. readonly 权限下对敏感主机路径与 Skill 来源路径执行裁剪脱敏。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import type { ExecutorService, RuntimeInfo } from '@qiaozhi/orkest-contracts'

import { createCliLifecycleService } from '../src/cli-lifecycle-service.ts'
import { createHostObservationsPort, sanitizeEndpointUrl } from '../src/cli-observations.ts'
import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-013：账号邮箱/脱敏端点与只读 Skill 范围观测及权限裁剪', () => {
  it('sanitizeEndpointUrl 严格剥离 userinfo、query 与 fragment，非法地址返回 undefined', () => {
    assert.equal(sanitizeEndpointUrl('http://user:pass@127.0.0.1:11434/v1?api_key=sk-123#frag'), 'http://127.0.0.1:11434/v1')
    assert.equal(sanitizeEndpointUrl('https://api.example.com/openai/v1'), 'https://api.example.com/openai/v1')
    assert.equal(sanitizeEndpointUrl('not-a-valid-url'), undefined)
  })

  it('snapshot 填充已上报邮箱、脱敏本地端点及主机/双项目 Skill 观测，并在 readonly 下裁剪敏感路径', async () => {
    const f = await coreFixture()
    try {
      const now = () => '2026-12-20T16:00:00.000Z'
      const svc = createCliLifecycleService({
        store: f.store,
        now,
        runtimeId: 'local',
        initialFamilies: ['codex', 'opencode'],
        initialAccounts: [
          { familyId: 'codex', accountId: 'default', executorId: 'codex', profileName: '云端主号', deployment: 'cloud', bindingDir: '/home/u/.dsh/orkest/codex-main' },
          { familyId: 'opencode', accountId: 'local', executorId: 'opencode', profileName: '本地 Ollama', deployment: 'local', bindingDir: '/home/u/.dsh/orkest/opencode-local' },
        ],
        observations: {
          accountIdentityOf(executorId) {
            if (executorId === 'codex') return { email: 'alice@example.com' }
            if (executorId === 'opencode') return { endpointUrl: 'http://admin:secret@127.0.0.1:11434/v1?key=leak#top' }
            return undefined
          },
          skillsOf(familyId) {
            if (familyId !== 'codex') return []
            return [
              { name: 'global-lint', scope: 'host', sourceLabel: '/home/u/.codex/skills/global-lint', loaded: true },
              { name: 'repo-a-deploy', scope: 'project', projectId: 'proj-a', sourceLabel: '/work/repo-a/.agents/skills/repo-a-deploy', loaded: true },
              { name: 'repo-b-audit', scope: 'project', projectId: 'proj-b', sourceLabel: '/work/repo-b/.agents/skills/repo-b-audit', loaded: false },
            ]
          },
        },
      })
      await svc.bootstrap()

      // full 权限下：邮箱、脱敏端点、主机/双项目 Skill 完整可见
      const fullSnap = svc.snapshot('full')
      const codex = fullSnap.families.find(x => x.familyId === 'codex')!
      const opencode = fullSnap.families.find(x => x.familyId === 'opencode')!

      assert.equal(codex.accounts[0]?.email, 'alice@example.com')
      assert.equal(opencode.accounts[0]?.endpointUrl, 'http://127.0.0.1:11434/v1', '本地端点必须剥离 userinfo/query/fragment')
      assert.equal(codex.skills?.length, 3)
      assert.equal(codex.skills?.find(s => s.name === 'global-lint')?.scope, 'host')
      assert.equal(codex.skills?.find(s => s.name === 'repo-a-deploy')?.projectId, 'proj-a')
      assert.equal(codex.skills?.find(s => s.name === 'repo-b-audit')?.projectId, 'proj-b')

      // readonly 权限下：裁剪主机绝对路径与 Skill 来源路径
      const roSnap = svc.snapshot('readonly')
      const roCodex = roSnap.families.find(x => x.familyId === 'codex')!
      assert.equal(roCodex.accounts[0]?.bindingDir, undefined)
      for (const s of roCodex.skills ?? []) {
        assert.equal(s.sourceLabel.includes('/home/'), false, 'readonly 模式下 Skill 来源不得暴露主机绝对路径')
        assert.equal(s.sourceLabel.includes('/work/'), false, 'readonly 模式下 Skill 来源不得暴露项目绝对路径')
      }
    } finally {
      await f.close()
    }
  })

  it('F055-CODE-013 R2：换号后经实时核验，管理快照必须更新最新邮箱；仅目录存在的 Skill 必须标 loaded: false', async () => {
    const f = await coreFixture()
    const repoRoot = mkdtempSync(join(tmpdir(), 'orkest-code013-repo-'))
    try {
      const skillDir = join(repoRoot, '.agents', 'skills', 'unloaded-dir-skill')
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(join(skillDir, 'SKILL.md'), '# demo skill\n', 'utf8')

      // 登记项目与仓库以触发真实磁盘目录扫描
      await f.store.put('projects', {
        project_id: 'proj-1',
        title: '观测测试项目',
        state: 'active',
        created_at: '2026-12-20T16:00:00.000Z',
        updated_at: '2026-12-20T16:00:00.000Z',
      })
      await f.store.put('repo_refs', {
        repo_id: 'repo-1',
        project_id: 'proj-1',
        role: 'primary',
        display_name: 'repo-1',
        resolved_path: repoRoot,
        created_at: '2026-12-20T16:00:00.000Z',
        updated_at: '2026-12-20T16:00:00.000Z',
      })

      let currentEmail = 'first@example.com'
      let authIssuedAt: number | undefined
      const fakeExecutors = {
        list: async () => [{ descriptor: { id: 'codex', displayName: 'Codex' }, registration: 1 }],
      } as unknown as ExecutorService
      const fakeRuntimes = {
        local: async (): Promise<RuntimeInfo> => ({
          runtimeId: 'local',
          hostname: 'h',
          kind: 'local',
          state: 'online',
          observedAt: Date.parse('2026-12-20T16:00:30.000Z'),
          adapters: [
            {
              executorId: 'codex',
              runtimeId: 'local',
              state: 'online',
              observedAt: Date.parse('2026-12-20T16:00:30.000Z'),
              auth: {
                mode: 'cli_login',
                state: 'signed_in',
                email: currentEmail,
                ...(authIssuedAt === undefined ? {} : { authenticatedAt: authIssuedAt }),
              } as RuntimeInfo['adapters'][number]['auth'],
            },
          ],
        }),
      }

      const init = await initCliManagement({
        store: f.store,
        executors: fakeExecutors,
        runtimes: fakeRuntimes,
        now: () => '2026-12-20T16:00:00.000Z',
        displayNames: new Map([['codex', 'Codex']]),
      })
      try {
        const snap1 = init.cliLifecycle.snapshot('full')
        assert.equal(snap1.families.find(x => x.familyId === 'codex')?.accounts[0]?.email, 'first@example.com')

        // 模拟换号后进入待重登并完成新授权实时核验（runtimes.local 返回 second@example.com 与新授权签发时间）
        const accRec = f.store.get('cli_accounts', 'codex__default')!
        await f.store.put('cli_accounts', { ...accRec, requires_reauth: true, reauth_generation: 1, reauth_required_at: '2026-12-20T15:59:00.000Z' })
        currentEmail = 'second@example.com'
        authIssuedAt = Date.parse('2026-12-20T16:00:15.000Z')
        const unlocked = await init.cliLifecycle.verifyAndUnlockAccountReauth({ familyId: 'codex', accountId: 'default', generation: 1 })
        assert.equal(unlocked.ok, true)

        const snap2 = init.cliLifecycle.snapshot('full')
        assert.equal(
          snap2.families.find(x => x.familyId === 'codex')?.accounts[0]?.email,
          'second@example.com',
          '换号后经实时核验，管理快照必须更新最新邮箱而非停在启动快照',
        )

        // 校验仅目录存在但缺少实际加载证据的 Skill 必须标 loaded: false
        const port = createHostObservationsPort({ store: f.store, getAdapters: () => [] })
        const skills = port.skillsOf!('codex')
        const discovered = skills.find(s => s.name === 'unloaded-dir-skill')
        assert.ok(discovered, '应能发现项目目录中的 Skill')
        assert.equal(discovered.loaded, false, '仅磁盘目录存在 SKILL.md 缺少会话/项目实际加载证据时，绝不可记为 loaded: true')
      } finally {
        init.detach()
      }
    } finally {
      rmSync(repoRoot, { recursive: true, force: true })
      await f.close()
    }
  })
})
