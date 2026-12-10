/**
 * F011 T010（`FR-008`；design §5「目标正文的全部读点」，DOC-010）——结构断言：交付 / 预览 / 协作元信息的目标正文读点
 * 一律按 `(task, revision)` 经 `goalAt` 取，**不得**读 `tasks` 记录的 `.goal` 当前值（否则交付途中改目标会串版本）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const FILES = ['delivery-context.ts', 'collab-meta-source.ts', 'preview.ts']
/** `.goal` 读取（不含 `.goal_revision` / `.goal_echo*`）。 */
const GOAL_READ = /\.goal\b(?![_\w])/u

test('交付 / 预览 / 协作元信息不读 tasks 记录的 .goal（按版本经 goalAt 取）', () => {
  const offenders: string[] = []
  for (const file of FILES) {
    readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\*|\/\/)/u.test(line)) return
      if (GOAL_READ.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(offenders, [])
})

test('三处读点都经 goalAt 按版本取', () => {
  for (const file of FILES) assert.ok(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').includes('goalAt('), `${file} 没有经 goalAt 取目标正文`)
})
