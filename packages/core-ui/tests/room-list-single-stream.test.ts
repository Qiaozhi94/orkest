/**
 * F038-CODE-027 —— 会话列表推送流只有一个订阅点（工作台根部的 `useRoomList`）：会话面与全局搜索共用，
 * 不再各开一条 `watchRoomList`（会话面上曾同时两条）。结构断言（node 测试不加载 JSX / 客户端入口，同 workbench-wiring 的做法）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'

const ROOT = new URL('../src/client/', import.meta.url)
function sources(dir: URL): string[] {
  return readdirSync(dir).flatMap(name => {
    const url = new URL(name + (statSync(new URL(name, dir)).isDirectory() ? '/' : ''), dir)
    return statSync(url).isDirectory() ? sources(url) : /\.(ts|tsx)$/u.test(name) ? [url.pathname] : []
  })
}
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1')

test('createRoomListSource / watchRoomList 的调用点只有 use-room-list.ts（api.ts 的定义除外）', () => {
  const callers = sources(ROOT).filter(f => {
    const src = strip(readFileSync(f, 'utf8'))
    return /(?<!function )createRoomListSource\(|\.watchRoomList\(/u.test(src)
  }).map(f => f.slice(f.indexOf('/client/') + '/client/'.length)).sort()
  // room-list.ts 只定义 createRoomListSource；api.ts 的 watchRoomList 是门面定义（不是 `.watchRoomList(` 调用）。
  assert.deepEqual(callers, ['views/threads/use-room-list.ts'])
})

test('会话面与搜索宿主从参数拿会话列表状态，不自己订阅', () => {
  const surface = readFileSync(new URL('views/threads/threads-surface.tsx', ROOT), 'utf8')
  assert.match(surface, /export function ThreadsSurface\(\{ api, roomList,/u)
  const search = readFileSync(new URL('views/search-host.ts', ROOT), 'utf8')
  assert.match(search, /roomList: RoomListState/u)
  const wb = readFileSync(new URL('workbench.tsx', ROOT), 'utf8')
  assert.equal(wb.match(/useRoomList\(session\?\.api\)/gu)?.length, 1, '根部只订阅一次')
  assert.match(wb, /const roomList = useRoomList\(session\?\.api\)/u)
  assert.match(wb, /const search = useSearchHost\(session, host\?\.native\?\.\(\) \?\? \{\}, roomList, shortcutScope\)/u)
  assert.match(wb, /<ThreadsSurface api=\{session\.api\} roomList=\{roomList\}/u)
})
