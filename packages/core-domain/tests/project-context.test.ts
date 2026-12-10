/**
 * F012 T014（`FR-008`、`AC-008`）—— 参考仓的上下文段：有 typed ref，不计必需来源，不影响独立性；
 * 路径集不变不重复下发（不进 `FIXED_ROLES`：它让角色每轮都渲染）；范围面板不可取消。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BEHAVIOR_PROFILE, assembleContext, referenceReposRefIdOf, renderContext } from '../src/index.ts'
import type { AssemblyInput, ContextRef, WorkMode } from '../src/index.ts'

const REPOS = [{ repo_id: 'rep_a', resolved_path: '/ref/a' }, { repo_id: 'rep_b', resolved_path: '/ref/b' }]
const REF_ID = referenceReposRefIdOf(REPOS)

function input(over: { mode?: WorkMode; session?: AssemblyInput['session']; removed?: readonly { kind: string; id: string }[]; refId?: string | undefined } = {}): AssemblyInput {
  const mode = over.mode ?? 'discuss'
  return {
    mode,
    modeSource: 'user',
    snapshot: { room_id: 'rom', task: { task_id: 't', revision: 1 }, messages: [{ message_id: 'm1', seq: 1 }], dispatches: [] },
    dispatch: {
      dispatch_id: 'd', target_participant_id: 'p', source_message_id: 'm1',
      ...('refId' in over ? (over.refId === undefined ? {} : { reference_repos: over.refId }) : { reference_repos: REF_ID }),
    },
    session: over.session ?? { kind: 'new' },
    ...(over.removed === undefined ? {} : { override: { removed: over.removed, expanded: false } }),
  } as unknown as AssemblyInput
}

const refOf = (refs: readonly ContextRef[]): ContextRef | undefined => refs.find(r => r.role === 'reference_repos')

test('id 由路径集决定：与顺序无关；路径或成员变了 id 就变', () => {
  assert.equal(referenceReposRefIdOf([...REPOS].reverse()), REF_ID)
  assert.notEqual(referenceReposRefIdOf([REPOS[0]!]), REF_ID)
  assert.notEqual(referenceReposRefIdOf([{ repo_id: 'rep_a', resolved_path: '/ref/moved' }, REPOS[1]!]), REF_ID)
  assert.match(REF_ID, /^[a-zA-Z0-9_-]+$/u)
})

test('新会话：渲染一条 typed ref，kind / role 都是 reference_repos', () => {
  const out = assembleContext(input())
  assert.deepEqual(refOf(out.refs), { kind: 'reference_repos', id: REF_ID, role: 'reference_repos', delivery: 'rendered' })
  assert.equal(out.failure, undefined)
})

test('没有参考仓：没有这条', () => {
  assert.equal(refOf(assembleContext(input({ refId: undefined })).refs), undefined)
})

test('同一会话路径集不变：不重复下发（已在会话中）；变了才下发', () => {
  const resumed = (rendered: readonly string[]) => input({ session: { kind: 'resume', renderedInSession: rendered, ownAnswers: [] } as never })
  assert.equal(refOf(assembleContext(resumed([REF_ID])).refs)?.delivery, 'in_session')
  assert.equal(refOf(assembleContext(resumed(['别的摘要'])).refs)?.delivery, 'rendered')
})

test('不计入任何行为的必需来源：所有行为都带它，缺它也不算缺项', () => {
  for (const mode of Object.keys(BEHAVIOR_PROFILE) as WorkMode[]) {
    assert.equal((BEHAVIOR_PROFILE[mode].primitives.requiredRoles as readonly string[]).includes('reference_repos'), false, mode)
    const withRepos = assembleContext(input({ mode }))
    const without = assembleContext(input({ mode, refId: undefined }))
    assert.deepEqual(withRepos.missing, without.missing, `${mode}：有没有参考仓，缺项一样`)
    assert.equal(withRepos.failure, without.failure, mode)
    assert.ok(refOf(withRepos.refs) !== undefined, `${mode}：一视同仁都带`)
  }
})

test('范围面板不可取消：按 id 移除也还在', () => {
  const out = assembleContext(input({ removed: [{ kind: 'reference_repos', id: REF_ID }] }))
  assert.equal(refOf(out.refs)?.delivery, 'rendered')
})

test('渲染：独立段标题写明只读是约定、不强制', () => {
  const text = renderContext([
    { kind: 'reference_repos', id: REF_ID, role: 'reference_repos', delivery: 'rendered' } as ContextRef,
    { kind: 'instruction', id: 'i', role: 'instruction', delivery: 'rendered' } as ContextRef,
  ], r => (r.kind === 'reference_repos' ? '- a：/ref/a' : '做点事'), 'implement')
  assert.match(text, /参考代码仓/u)
  assert.match(text, /不强制/u)
  assert.match(text, /- a：\/ref\/a/u)
  assert.ok(text.indexOf('参考代码仓') < text.indexOf('做点事'), '排在指令之前')
})

test('已在会话中的不渲染', () => {
  const text = renderContext([{ kind: 'reference_repos', id: REF_ID, role: 'reference_repos', delivery: 'in_session' } as ContextRef], () => '- a', 'implement')
  assert.doesNotMatch(text, /参考代码仓/u)
})
