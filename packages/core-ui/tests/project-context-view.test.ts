/**
 * F012 T021（`FR-008`、`AC-008`）—— 「这次给了它什么」与范围面板里的参考仓：不可取消，已移除的仍能写出名字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isFixedScopeRole } from '../src/client/dispatch-model.ts'
import { givenRolesOf, roleLabelOf } from '../src/client/role-label.ts'
import { REFERENCE_REPO_COPY, referenceReposLabelOf } from '../src/client/views/project/project-context-label.ts'

const repos = [
  { repo_id: 'a', display_name: '接口文档', removed: false },
  { repo_id: 'b', display_name: '旧 SDK', removed: true },
]

test('按派工记下的 id 写名字；已移除的注明', () => {
  assert.equal(referenceReposLabelOf({ reference_repo_ids: ['a', 'b'] }, repos), '接口文档、旧 SDK（已移除）')
})

test('记录也读不到时不编名字，也不把别的条目吞掉', () => {
  assert.equal(referenceReposLabelOf({ reference_repo_ids: ['gone', 'a'] }, repos), `${REFERENCE_REPO_COPY.unknown}、接口文档`)
  assert.equal(referenceReposLabelOf({ reference_repo_ids: ['a'] }, undefined), REFERENCE_REPO_COPY.unknown)
})

test('只显示派工当时记下的，不显示项目现在的参考仓', () => {
  assert.equal(referenceReposLabelOf({ reference_repo_ids: ['b'] }, repos), '旧 SDK（已移除）')
})

test('派工上没有记 id 时不留空白', () => {
  assert.equal(referenceReposLabelOf({}, repos), REFERENCE_REPO_COPY.none)
})

test('范围面板：参考仓是固定角色，不能取消', () => {
  assert.equal(isFixedScopeRole('reference_repos'), true)
})

test('「这次给了它什么」：有参考仓才出这一行，文案不写内部键名', () => {
  assert.equal(givenRolesOf('implement', ['goal']).includes('reference_repos'), false)
  assert.equal(givenRolesOf('implement', ['goal', 'reference_repos']).includes('reference_repos'), true)
  assert.equal(roleLabelOf('reference_repos', 'implement'), '参考代码仓')
})
