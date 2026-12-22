/**
 * F055-CODE-003 回归测试：
 * 1. 两个隔离假账号（agy）：仅清理目标账号令牌并保留历史，另一个账号的凭据与历史完全原状；
 * 2. agy 定向删除校验基目录、所有中间父目录与目标文件均非符号链接且在允许托管根内，拒绝 symlink 逃逸；
 * 3. 接入只读认证复查（verifyAuthState）：人工登出后点击复查可得到肯定退出 verified_signed_out；
 * 4. initCliManagement 生产接线导入各账号真实 binding_dir 并打通只读认证复查。
 */

import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { agyGeminiDirOf, cliAccountRecordIdOf, codexPrivateHomeOf } from '@qiaozhi/orkest-contracts'
import type { ExecutorService, RuntimeService } from '@qiaozhi/orkest-contracts'
import type { CliAccountRecord } from '@qiaozhi/orkest-core-storage'

import { createCliCredentialCleaner } from '../src/cli-credential-cleaner.ts'
import { initCliManagement } from '../src/cli-wiring.ts'
import { coreFixture } from './support/core.ts'

describe('F055-CODE-003：生产凭据清理、只读复查与 agy 安全定向删除', () => {
  it('两个隔离 agy 假账号：账号 1 肯定退出且历史保留，账号 2 凭据与历史原封不动', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orkest-code003-agy-'))
    try {
      const dir1 = join(root, 'acc-1')
      const dir2 = join(root, 'acc-2')
      for (const d of [dir1, dir2]) {
        mkdirSync(join(d, 'antigravity-cli'), { recursive: true })
        mkdirSync(join(d, 'history'), { recursive: true })
        writeFileSync(join(d, 'antigravity-cli', 'antigravity-oauth-token'), 'tok-secret', 'utf8')
        writeFileSync(join(d, 'history', 'chat.json'), '{"keep":true}', 'utf8')
      }

      const cleaner = createCliCredentialCleaner({
        now: () => '2026-12-20T12:00:00.000Z',
        env: {},
        allowedManagedRoot: root,
        verifyAuthState: async executorId => ({
          state: executorId === 'agy-acc1' && !existsSync(join(dir1, 'antigravity-cli', 'antigravity-oauth-token')) ? 'signed_out' : 'signed_in',
        }),
      })

      const acc1: CliAccountRecord = {
        record_id: cliAccountRecordIdOf('agy', 'acc1'),
        family_id: 'agy',
        account_id: 'acc1',
        executor_id: 'agy-acc1',
        profile_name: '工作号',
        binding_dir: dir1,
        requires_reauth: false,
        updated_at: '2026-12-20T12:00:00.000Z',
      }

      const res = await cleaner.revokeAndVerify(acc1, { familyId: 'agy', opId: 'op-1', generation: 1 })
      assert.equal(res.outcome, 'verified_signed_out')
      assert.equal(existsSync(join(dir1, 'antigravity-cli', 'antigravity-oauth-token')), false, '账号 1 令牌应被定向删除')
      assert.equal(readFileSync(join(dir1, 'history', 'chat.json'), 'utf8'), '{"keep":true}', '账号 1 历史必须完整保留')
      assert.equal(readFileSync(join(dir2, 'antigravity-cli', 'antigravity-oauth-token'), 'utf8'), 'tok-secret', '账号 2 凭据必须原封不动')
      assert.equal(readFileSync(join(dir2, 'history', 'chat.json'), 'utf8'), '{"keep":true}', '账号 2 历史必须原封不动')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('agy 定向删除发现父目录或目标文件为符号链接逃逸时拒绝删除并保留外部文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orkest-code003-sym-'))
    const outside = mkdtempSync(join(tmpdir(), 'orkest-code003-outside-'))
    try {
      const victim = join(outside, 'antigravity-oauth-token')
      writeFileSync(victim, 'DO_NOT_DELETE', 'utf8')

      const dir = join(root, 'acc-symlink')
      mkdirSync(dir, { recursive: true })
      // 父目录是符号链接，指向托管目录外的目录！
      symlinkSync(outside, join(dir, 'antigravity-cli'))

      const cleaner = createCliCredentialCleaner({
        now: () => '2026-12-20T12:00:00.000Z',
        env: {},
        allowedManagedRoot: root,
        verifyAuthState: async () => ({ state: 'signed_out' }),
      })
      const acc: CliAccountRecord = {
        record_id: cliAccountRecordIdOf('agy', 'sym'),
        family_id: 'agy',
        account_id: 'sym',
        executor_id: 'agy-sym',
        profile_name: '恶意链接号',
        binding_dir: dir,
        requires_reauth: false,
        updated_at: '2026-12-20T12:00:00.000Z',
      }

      const res = await cleaner.revokeAndVerify(acc, { familyId: 'agy', opId: 'op-sym', generation: 1 })
      assert.equal(res.outcome, 'target_changed', '父目录符号链接逃逸必须拒绝并返回 target_changed')
      assert.equal(existsSync(victim), true, '外部文件绝不可被穿透删除')
      assert.equal(readFileSync(victim, 'utf8'), 'DO_NOT_DELETE', '外部文件必须完好无损')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('未接命令探针但接通只读认证复查：未登出时要求人工续办，人工登出后重试返回 verified_signed_out', async () => {
    let loggedIn = true
    const cleaner = createCliCredentialCleaner({
      now: () => '2026-12-20T12:00:00.000Z',
      env: {},
      verifyAuthState: async () => ({ state: loggedIn ? 'signed_in' : 'signed_out' }),
    })
    const acc: CliAccountRecord = {
      record_id: cliAccountRecordIdOf('opencode', 'default'),
      family_id: 'opencode',
      account_id: 'default',
      executor_id: 'opencode',
      profile_name: '主号',
      requires_reauth: false,
      updated_at: '2026-12-20T12:00:00.000Z',
    }

    const first = await cleaner.revokeAndVerify(acc, { familyId: 'opencode', opId: 'op-oc', generation: 1 })
    assert.equal(first.outcome, 'manual_required')

    loggedIn = false
    const retry = await cleaner.revokeAndVerify(acc, { familyId: 'opencode', opId: 'op-oc', generation: 1 })
    assert.equal(retry.outcome, 'verified_signed_out')
  })

  it('initCliManagement 自动导入 agy 与私有 codex 账号的真实 binding_dir 并接通只读认证复查', async () => {
    const f = await coreFixture()
    const profileDir = mkdtempSync(join(tmpdir(), 'orkest-code003-profile-'))
    try {
      const agyDir = agyGeminiDirOf(profileDir, 'work')
      const codexDir = codexPrivateHomeOf(profileDir, 'work')
      mkdirSync(agyDir, { recursive: true })
      mkdirSync(codexDir, { recursive: true })

      const executors: ExecutorService = {
        list: async () => [
          { descriptor: { id: 'agy-work', displayName: 'agy（工作号）', kind: 'cli' } } as never,
          { descriptor: { id: 'codex-work', displayName: 'Codex（工作号）', kind: 'cli' } } as never,
        ],
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({
          runtimeId: 'local',
          observedAt: '2026-12-20T12:00:00.000Z',
          executors: [
            { executorId: 'agy-work', online: true, auth: { state: 'signed_out' }, effectiveConfig: [{ label: '私有目录', value: agyDir }] },
            { executorId: 'codex-work', online: true, auth: { state: 'signed_out' }, effectiveConfig: [{ label: '私有目录', value: codexDir }] },
          ],
        }) as never,
      }

      const mgmt = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        cliHost: { getProfileDir: () => profileDir },
        now: () => '2026-12-20T12:00:00.000Z',
        displayNames: new Map([['agy-work', 'agy（工作号）'], ['codex-work', 'Codex（工作号）']]),
      })

      const agyAcc = f.store.get('cli_accounts', cliAccountRecordIdOf('agy', 'work'))
      const codexAcc = f.store.get('cli_accounts', cliAccountRecordIdOf('codex', 'work'))
      assert.equal(agyAcc?.binding_dir, agyDir, '应自动导入 agy 账号的真实受管私有目录')
      assert.equal(codexAcc?.binding_dir, codexDir, '应自动导入私有 codex 账号的真实受管目录')

      // 移除 agy（已 signed_out）应通过生产接线拿到 verified_signed_out 并落盘 removed
      const prev = await mgmt.cliLifecycle.previewRemoveFamily({ familyId: 'agy' })
      assert.equal(prev.ok, true)
      const confirmed = await mgmt.cliLifecycle.confirmRemoveFamily({
        opId: 'op-prod-rm-agy',
        familyId: 'agy',
        expectedRevision: prev.preview!.expectedRevision,
        previewDigest: prev.preview!.previewDigest,
      })
      assert.equal(confirmed.ok, true)
      assert.equal(confirmed.family?.state, 'removed')
    } finally {
      rmSync(profileDir, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-003 R2：手选二进制路径与系统命令名不同时，退出与最终复检均绑定同一手选路径；缺少绑定目录的 Codex 拒跑裸命令转人工', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orkest-code003-r2-'))
    try {
      const customCodexBin = '/opt/custom/bin/codex-special'
      const customZcodeBin = '/opt/custom/bin/zcode-special'
      const codexWorkDir = join(root, 'codex-work-home')
      mkdirSync(codexWorkDir, { recursive: true })
      const executed: { argv: readonly string[]; env?: Readonly<Record<string, string>> }[] = []

      const cleaner = createCliCredentialCleaner({
        now: () => '2026-12-20T12:00:00.000Z',
        env: {},
        resolveBinaryPath: acc => acc.family_id === 'codex' ? customCodexBin : (acc.family_id === 'zcode' ? customZcodeBin : undefined),
        runCommand: async spec => {
          executed.push({ argv: spec.argv, ...(spec.env === undefined ? {} : { env: spec.env }) })
          if (spec.argv[0] === customCodexBin && spec.argv[1] === 'login') {
            return { exitCode: 0, stdout: 'not logged in', stderr: '' }
          }
          if (spec.argv[0] === customZcodeBin && spec.argv[1] === 'auth') {
            return { exitCode: 0, stdout: 'oauth_signed_out', stderr: '' }
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' }
        },
        // 模拟已单账号注销后适配器不在注册表中，verifyAuthState 返回 unknown
        verifyAuthState: async () => ({ state: 'unknown', reason: '适配器已注销' }),
      })

      // 1) 缺少 binding_dir 的 Codex 绝不可调用裸 `codex logout`，必须转 manual_required
      const bareCodex: CliAccountRecord = {
        record_id: cliAccountRecordIdOf('codex', 'default'),
        family_id: 'codex',
        account_id: 'default',
        executor_id: 'codex',
        profile_name: '无绑定目录号',
        requires_reauth: false,
        updated_at: '2026-12-20T12:00:00.000Z',
      }
      const bareRes = await cleaner.revokeAndVerify(bareCodex, { familyId: 'codex', opId: 'op-bare', generation: 1 })
      assert.equal(bareRes.outcome, 'manual_required', '缺少受管绑定目录的 Codex 必须停在 manual_required')
      assert.equal(executed.length, 0, '缺少受管绑定目录时绝不可执行任何裸登出命令')

      // 2) 已单账号注销但保留受管目录的 codex-work：退出与最终只读复检必须都走 customCodexBin + CODEX_HOME，且最终复检拿到 verified_signed_out
      const retiredCodex: CliAccountRecord = {
        record_id: cliAccountRecordIdOf('codex', 'work'),
        family_id: 'codex',
        account_id: 'work',
        executor_id: 'codex-work',
        profile_name: '工作号',
        binding_dir: codexWorkDir,
        retired: true,
        requires_reauth: false,
        updated_at: '2026-12-20T12:00:00.000Z',
      }
      const revoked = await cleaner.revokeAndVerify(retiredCodex, { familyId: 'codex', opId: 'op-work', generation: 1 })
      assert.equal(revoked.outcome, 'verified_signed_out')
      assert.equal(executed[0]?.argv[0], customCodexBin, '退出命令必须使用手选二进制路径')
      assert.equal(executed[0]?.env?.['CODEX_HOME'], codexWorkDir, '退出命令必须绑定目标账号目录')

      const recheck = await cleaner.verifySignedOutOnly!(retiredCodex, { familyId: 'codex', opId: 'op-work', generation: 1 })
      assert.equal(recheck.outcome, 'verified_signed_out', '已注销单账号保留目录的最终复检必须通过定向只读命令拿到 verified_signed_out')
      const lastCmd = executed[executed.length - 1]
      assert.equal(lastCmd?.argv[0], customCodexBin, '最终复检必须绑定同一手选二进制路径')
      assert.equal(lastCmd?.env?.['CODEX_HOME'], codexWorkDir, '最终复检必须绑定同一账号目录')

      // 3) zcode 也必须使用手选路径
      const zcodeAcc: CliAccountRecord = {
        record_id: cliAccountRecordIdOf('zcode', 'default'),
        family_id: 'zcode',
        account_id: 'default',
        executor_id: 'zcode',
        profile_name: '主号',
        requires_reauth: false,
        updated_at: '2026-12-20T12:00:00.000Z',
      }
      const zRes = await cleaner.revokeAndVerify(zcodeAcc, { familyId: 'zcode', opId: 'op-z', generation: 1 })
      assert.equal(zRes.outcome, 'verified_signed_out')
      assert.ok(executed.some(c => c.argv[0] === customZcodeBin && c.argv[1] === 'logout'), 'zcode 退出必须使用手选路径')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('F055-CODE-003 R3：首次状态检查后切换配置路径，最终复检必须拦截 target_changed 且绝不执行新路径；解析失败不得回退裸命令', async () => {
    const f = await coreFixture()
    const root = mkdtempSync(join(tmpdir(), 'orkest-code003-r3-'))
    try {
      const binA = join(root, 'codex-a')
      const binB = join(root, 'codex-b')
      const workDir = join(root, 'codex-work-dir')
      mkdirSync(workDir, { recursive: true })
      writeFileSync(binA, '#!/bin/sh\necho 1.0.0\n', 'utf8')
      writeFileSync(binB, '#!/bin/sh\necho 1.0.0\n', 'utf8')
      chmodSync(binA, 0o755)
      chmodSync(binB, 0o755)

      let activeCodexPath: string | undefined = binA
      const executed: { readonly argv: readonly string[]; readonly codexHome?: string }[] = []

      const settingsService = {
        writable: true,
        describe: () => [
          { ns: 'orkest-runner-local', revision: 1, value: { cliPaths: activeCodexPath === undefined ? {} : { codex: activeCodexPath } } },
        ],
        mutate: async () => {},
      }
      const subprocessService = {
        spawn: (spec: { readonly argv: readonly string[]; readonly env?: Record<string, string | undefined> }) => {
          executed.push({ argv: spec.argv, ...(spec.env?.['CODEX_HOME'] === undefined ? {} : { codexHome: spec.env['CODEX_HOME'] }) })
          let stdout = 'ok\n'
          if (spec.argv[1] === 'login' && spec.argv[2] === 'status') {
            stdout = 'not logged in\n'
            // 首次状态检查完成后，模拟宿主配置将路径从 binA 切换到 binB！
            if (activeCodexPath === binA) activeCodexPath = binB
          }
          return {
            stdout: {
              on(ev: string, cb: (chunk: Uint8Array) => void) {
                if (ev === 'data') queueMicrotask(() => cb(Buffer.from(stdout, 'utf8')))
              },
              once(ev: string, cb: () => void) {
                if (ev === 'end') queueMicrotask(() => cb())
              },
            },
            done: Promise.resolve({ exitCode: 0 }),
            terminate() {},
          }
        },
      }
      const executors = {
        list: async () => [{ descriptor: { id: 'codex-work', displayName: '工作号', kind: 'cli' } }],
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async () => ({
          runtimeId: 'local',
          hostname: 'h',
          kind: 'local',
          state: 'online',
          observedAt: Date.now(),
          adapters: [
            // 已注销单账号不在活跃探测列表中，或仅返回未知认证态，强制走定向命令复检
            { executorId: 'codex-work', runtimeId: 'local', state: 'online', observedAt: Date.now(), auth: { mode: 'cli_login', state: 'signed_in' }, effectiveConfig: [{ label: '私有目录', value: workDir }] },
          ],
        }),
      }

      const init = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        cliHost: {
          getSettings: () => settingsService,
          getSubprocess: () => subprocessService as never,
        },
        now: () => '2026-12-20T12:30:00.000Z',
        displayNames: new Map([['codex-work', '工作号']]),
      })
      try {
        const prev = await init.cliLifecycle.previewRemoveFamily({ familyId: 'codex' })
        assert.equal(prev.ok, true)

        const rm = await init.cliLifecycle.confirmRemoveFamily({
          opId: 'op-rm-bin-switch',
          familyId: 'codex',
          expectedRevision: prev.preview!.expectedRevision,
          previewDigest: prev.preview!.previewDigest,
        })
        assert.equal(rm.ok, false, '首次状态检查后切换执行文件路径绝不可判定移除成功')
        assert.equal(rm.code, 'target_changed', '执行文件路径变化必须返回 target_changed 要求重新预览确认')
        assert.equal(executed.some(e => e.argv[0] === binB), false, '绝不可用切换后的新路径 binB 执行最终复检')

        // 场景 2：当配置了 resolveBinaryPath 但解析不到任何路径时，绝不回退执行裸命令名 `codex`
        const executed2: string[][] = []
        const strictCleaner = createCliCredentialCleaner({
          now: () => '2026-12-20T12:30:00.000Z',
          env: {},
          resolveBinaryPath: () => undefined,
          runCommand: async spec => {
            executed2.push([...spec.argv])
            return { exitCode: 0, stdout: 'not logged in', stderr: '' }
          },
        })
        const acc: CliAccountRecord = {
          record_id: cliAccountRecordIdOf('codex', 'work'),
          family_id: 'codex',
          account_id: 'work',
          executor_id: 'codex-work',
          profile_name: '工作号',
          binding_dir: workDir,
          requires_reauth: false,
          updated_at: '2026-12-20T12:30:00.000Z',
        }
        const noBinRes = await strictCleaner.revokeAndVerify(acc, { familyId: 'codex', opId: 'op-nobin', generation: 1 })
        assert.equal(noBinRes.outcome, 'manual_required', '解析不到已确认执行文件路径时必须转人工，不得回退裸命令')
        assert.equal(executed2.length, 0, '解析失败时绝不可调用裸命令名 codex')
      } finally {
        init.detach()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      await f.close()
    }
  })

  it('F055-CODE-003 R4：只读认证探测期间将路径从 A 切至 B，必须直接返回 target_changed 且对 B 的命令调用数为零', async () => {
    const f = await coreFixture()
    const root = mkdtempSync(join(tmpdir(), 'orkest-code003-r4-'))
    try {
      const binA = join(root, 'codex-a')
      const binB = join(root, 'codex-b')
      const workDir = join(root, 'codex-work-dir')
      mkdirSync(workDir, { recursive: true })
      writeFileSync(binA, '#!/bin/sh\necho 1.0.0\n', 'utf8')
      writeFileSync(binB, '#!/bin/sh\necho 1.0.0\n', 'utf8')
      chmodSync(binA, 0o755)
      chmodSync(binB, 0o755)

      let activeCodexPath = binA
      let switchOnNextForceProbe = false
      const executed: readonly string[][] = []

      const settingsService = {
        writable: true,
        describe: () => [
          { ns: 'orkest-runner-local', revision: 1, value: { cliPaths: { codex: activeCodexPath } } },
        ],
        mutate: async () => {},
      }
      const subprocessService = {
        spawn: (spec: { readonly argv: readonly string[] }) => {
          (executed as string[][]).push([...spec.argv])
          return {
            stdout: {
              on(ev: string, cb: (chunk: Uint8Array) => void) {
                if (ev === 'data') queueMicrotask(() => cb(Buffer.from('not logged in\n', 'utf8')))
              },
              once(ev: string, cb: () => void) {
                if (ev === 'end') queueMicrotask(() => cb())
              },
            },
            done: Promise.resolve({ exitCode: 0 }),
            terminate() {},
          }
        },
      }
      const executors = {
        list: async () => [{ descriptor: { id: 'codex-work', displayName: '工作号', kind: 'cli' } }],
      } as unknown as ExecutorService
      const runtimes: Pick<RuntimeService, 'local' | 'live' | 'subscribe'> = {
        local: async opts => {
          if (opts?.force === true && switchOnNextForceProbe) {
            switchOnNextForceProbe = false
            // 模拟在只读认证探测期间宿主配置将路径从 binA 切换到了 binB！
            activeCodexPath = binB
          }
          return {
            runtimeId: 'local',
            hostname: 'h',
            kind: 'local',
            state: 'online',
            observedAt: Date.now(),
            adapters: [
              { executorId: 'codex-work', runtimeId: 'local', state: 'online', observedAt: Date.now(), auth: { mode: 'cli_login', state: 'signed_in' }, effectiveConfig: [{ label: '私有目录', value: workDir }] },
            ],
          }
        },
      }

      const init = await initCliManagement({
        store: f.store,
        executors,
        runtimes,
        cliHost: {
          getSettings: () => settingsService,
          getSubprocess: () => subprocessService as never,
        },
        now: () => '2026-12-20T12:45:00.000Z',
        displayNames: new Map([['codex-work', '工作号']]),
      })
      try {
        const prev = await init.cliLifecycle.previewRemoveFamily({ familyId: 'codex' })
        assert.equal(prev.ok, true)

        switchOnNextForceProbe = true
        const rm = await init.cliLifecycle.confirmRemoveFamily({
          opId: 'op-rm-probe-race',
          familyId: 'codex',
          expectedRevision: prev.preview!.expectedRevision,
          previewDigest: prev.preview!.previewDigest,
        })
        assert.equal(rm.ok, false)
        assert.equal(rm.code, 'target_changed', '认证探测期间路径切换必须立即返回 target_changed')
        assert.equal(executed.filter(argv => argv[0] === binB).length, 0, '绝不可用切换后的未确认执行文件 binB 执行登出命令')
      } finally {
        init.detach()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
      await f.close()
    }
  })
})
