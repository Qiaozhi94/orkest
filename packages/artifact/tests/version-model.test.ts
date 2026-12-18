import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compareVersions, groupFiles } from '../src/client/version-model.ts'

function ready(text: string) {
  return { status: 'ready', kind: 'text', text, bytes: text.length, truncated: false, ref: 'test' } as const
}

test('交付目录保留原路径和同类文件的登记顺序', () => {
  const files = ['src/a.ts', 'DOC/test-report.md', 'a.py', '设计.md', 'a.zip'].map(path => ({
    id: path, title: path, path, currentRevision: 1, revisions: [], state: 'active' as const,
  }))
  assert.deepEqual(groupFiles(files), [
    ['源代码', [files[0], files[2]]], ['测试报告', [files[1]]], ['文档', [files[3]]], ['其他文件', [files[4]]],
  ])
})

test('多段变更保留中间未修改行且能还原两端原文，包括空文件、空行和重复行', () => {
  for (const [a, b] of [
    ['a\nb\nc\nd\ne', 'a\n1\nc\n2\ne'], ['a\n\nb\n', 'b\na\nb\nb\n'], ['', 'a'], ['b', ''], ['a', 'a\n'],
  ] as const) {
    const result = compareVersions(ready(a), ready(b))
    assert.ok('lines' in result)
    const { lines } = result
    assert.equal(lines.filter(l => l.kind !== 'added').map(l => l.text).join('\n'), a)
    assert.equal(lines.filter(l => l.kind !== 'removed').map(l => l.text).join('\n'), b)
    if (a.includes('c')) assert.deepEqual(lines.filter(l => l.kind === 'same').map(l => l.text), ['a', 'c', 'e'])
  }
})

test('相同、缺失、校验失败、二进制、截断及超预算版本给出区别明确的提示', () => {
  const a = ready('a')
  assert.deepEqual(compareVersions(a, a), { notice: '两个版本的内容相同。' })
  for (const status of ['missing', 'hash_mismatch'] as const) {
    assert.deepEqual(compareVersions({ status, message: '' }, a), { notice: '有版本无法读取，不能比较。' })
  }
  assert.deepEqual(compareVersions(a, { status: 'ready', kind: 'binary', ref: 'b', bytes: 1 }), { notice: '二进制文件不支持文本比较。' })
  assert.deepEqual(compareVersions(a, { ...a, truncated: true }), { notice: '预览已截断，请下载完整版本后比较。' })
  const large = { notice: '文件行数或变更范围过大，请下载后比较。' }
  assert.deepEqual(compareVersions(ready('a\n'.repeat(1100)), ready('b\n'.repeat(1100))), large)
  assert.deepEqual(compareVersions(ready('a\n'.repeat(4001)), a), large)
})
