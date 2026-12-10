/**
 * F042 T015（`FR-008`、`AC-008`）—— 文件树「显示隐藏」：默认隐藏 `node_modules` 与 `.` 开头的**目录**（`.env` 这类文件照常列出），
 * 开关只影响显示；`.git` 在任何情况下都不列（F012 FR-010）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { ProjectDirEntry } from '@qiaozhi/orkest-core-service/types'

import { treeRowsOf } from '../src/client/views/project/project-model.ts'

const dir = (name: string, path = name): ProjectDirEntry => ({ name, path, kind: 'directory' }) as ProjectDirEntry
const file = (name: string, path = name): ProjectDirEntry => ({ name, path, kind: 'file' }) as ProjectDirEntry
const link = (name: string, to: 'directory' | 'file'): ProjectDirEntry => ({ name, path: name, kind: 'symlink', link: to }) as ProjectDirEntry

const root = [dir('.claude'), dir('.git'), dir('node_modules'), dir('src'), link('.cache', 'directory'), link('.envrc', 'file'), file('.env'), file('.git'), file('README.md')]
const names = (showHidden: boolean, extra: Record<string, readonly ProjectDirEntry[]> = {}, expanded: readonly string[] = []): string[] => {
  const dirs = new Map<string, { entries: readonly ProjectDirEntry[]; truncated: boolean }>([['', { entries: root, truncated: false }]])
  for (const [k, v] of Object.entries(extra)) dirs.set(k, { entries: v, truncated: false })
  return treeRowsOf({ dirs, expanded: new Set(expanded), filter: '', showHidden }).flatMap(r => (r.type === 'entry' ? [r.entry.path] : []))
}

test('默认：不列 node_modules 与 . 开头的目录（含指向目录的链接）；. 开头的文件照常列出；.git 不列', () => {
  assert.deepEqual(names(false), ['src', '.envrc', '.env', 'README.md'])
})

test('打开「显示隐藏」：node_modules 与 . 开头的目录出现，.git（目录或文件）仍不列', () => {
  assert.deepEqual(names(true), ['.claude', 'node_modules', 'src', '.cache', '.envrc', '.env', 'README.md'])
})

test('深层同样适用：子目录里的 node_modules 与 . 目录也按开关显示', () => {
  const extra = { src: [dir('node_modules', 'src/node_modules'), dir('.turbo', 'src/.turbo'), file('a.ts', 'src/a.ts')] }
  assert.deepEqual(names(false, extra, ['src']), ['src', 'src/a.ts', '.envrc', '.env', 'README.md'])
  assert.deepEqual(names(true, extra, ['src']).slice(0, 5), ['.claude', 'node_modules', 'src', 'src/node_modules', 'src/.turbo'])
})

test('缺省（不传开关）按关处理', () => {
  const dirs = new Map([['', { entries: root, truncated: false }]])
  assert.equal(treeRowsOf({ dirs, expanded: new Set(), filter: '' }).some(r => r.type === 'entry' && r.entry.name === 'node_modules'), false)
})
