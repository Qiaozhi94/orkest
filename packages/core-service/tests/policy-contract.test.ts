/**
 * F004 T016：独立性结论与 ref 视图经只读契约暴露（spec IR-003 / TR-002、AC-011；system-design §3.4）。
 *
 * `dispatch.policy` 贡献点（F016 的 Evidence）只经 `@qiaozhi/orkest-contracts` 读取：词表与视图类型在 contracts 里是唯一来源，
 * core-domain 原样再导出；contracts 是纯契约包，不依赖任何实现包，插件因此无从 value-import 实现（架构纪律三）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import * as contracts from '@qiaozhi/orkest-contracts'
import type { DispatchPolicyView } from '@qiaozhi/orkest-contracts'
import * as domain from '@qiaozhi/orkest-core-domain'

import { ProjectionService } from '../src/logic.ts'
import { CLAUDE, CODEX, dispatchHarness } from './support/dispatch-harness.ts'
import { answered, delivered, executionOf } from './support/mode-harness.ts'

test('词表只有一个来源：contracts 定义，core-domain 原样再导出（同一个对象）', () => {
  for (const name of ['WORK_MODES', 'CONTEXT_REF_KINDS', 'CONTEXT_ROLES', 'CONTEXT_DELIVERIES', 'INDEPENDENCE_VERDICTS'] as const) {
    assert.ok(name in contracts, `contracts 缺 ${name}`)
    assert.equal((domain as Record<string, unknown>)[name], (contracts as Record<string, unknown>)[name], name)
  }
  assert.deepEqual([...contracts.INDEPENDENCE_VERDICTS], ['independent', 'correlated', 'degraded'])
})

test('contracts 是纯契约包：没有运行时依赖，源码只引用包内相对路径', () => {
  const root = new URL('../../contracts/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { dependencies?: Record<string, string> }
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}), [])
  // 递归所有子目录；认单双引号的 `from`、`export … from`、裸 `import '…'`、`import('…')` 与 `require('…')`（F004-CODE-013）。
  const specifiers = /(?:from\s*|import\s*\(?\s*|require\s*\(\s*)['"]([^'"]+)['"]/g
  // 相对路径按文件所在目录解析，解析结果必须仍在 contracts/src 之内：`../../core-domain/src/…` 这类越出包界的写法同样算违规（F004-CODE-017）。
  const src = new URL('src/', root)
  const walk = (dir: URL): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(new URL(`${e.name}/`, dir)); continue }
      const text = readFileSync(new URL(e.name, dir), 'utf8')
      const outside = [...text.matchAll(specifiers)].map(m => m[1] ?? '')
        .filter(i => !((i.startsWith('./') || i.startsWith('../')) && new URL(i, dir).href.startsWith(src.href)))
      assert.deepEqual(outside, [], `${dir.pathname}${e.name}`)
    }
  }
  walk(src)
})

test('dispatchPolicyViewOf：验证派工的只读视图带组合、会话、冷启动、独立性与 ref；类型就是契约类型', async () => {
  const h = await dispatchHarness()
  try {
    const impl = await answered(h, 'm-1', 'implement', '写好了。')
    const verify = await delivered(h, 'm-v', 'verify', [CLAUDE.comboRef], { subjectDispatchId: impl.dispatch_id })
    const view: DispatchPolicyView | undefined = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents }).dispatchPolicyView(verify.dispatch_id)
    const exec = executionOf(h, verify.dispatch_id)
    assert.deepEqual(view, {
      dispatchId: verify.dispatch_id, mode: 'verify', comboRef: CLAUDE.comboRef, executorSessionId: exec?.executor_session_id, coldStart: true,
      independence: verify.independence, contextRefs: verify.context_refs,
    })
    assert.equal(view?.independence?.verdict, 'independent')
    const implView = new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents }).dispatchPolicyView(impl.dispatch_id)
    assert.deepEqual([implView?.mode, implView?.comboRef, implView?.independence], ['implement', CODEX.comboRef, undefined])
    assert.equal(new ProjectionService({ store: h.f.store, readSessionEvents: h.executors.readSessionEvents }).dispatchPolicyView('dsp_nope'), undefined)
  } finally { await h.f.close() }
})

test('F003 历史派工：视图不回填 mode / independence，ref 列表为空（NFR-004）', () => {
  const view = domain.dispatchPolicyViewOf({
    dispatch_id: 'dsp_old', room_id: 'r', origin: 'user', target_participant_id: 'p', combo_snapshot: { combo_ref: 'codex/x' }, instruction: 'i',
    context_sources: ['m1'], adoption: 'pending', state: 'settled', idempotency_key: 'k', created_at: 't',
  }, [])
  assert.deepEqual(view, { dispatchId: 'dsp_old', comboRef: 'codex/x', contextRefs: [] })
})
