/** F013 T010：插件配置的现读小工具。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { configValue, withLive } from '../src/config-values.ts'

test('configValue：volatile 引用读 .get()，普通值原样', () => {
  let v = 'a'
  assert.equal(configValue<string>({ get: () => v }), 'a')
  v = 'b'
  assert.equal(configValue<string>({ get: () => v }), 'b')
  assert.equal(configValue<string>('plain'), 'plain')
  assert.equal(configValue<string>(undefined), undefined)
})

test('withLive：取值时现读；固定字段保留；展开会定格（提醒调用方别展开）', () => {
  let path: string | undefined = '/a'
  const runner = { id: 'r' }
  const options = withLive({ runner }, { cliPath: () => path })
  assert.equal(options.runner, runner)
  assert.equal(options.cliPath, '/a')
  path = '/b'
  assert.equal(options.cliPath, '/b', '取值时现读')
  const frozen = { ...options }
  path = '/c'
  assert.equal(frozen.cliPath, '/b', '展开后定格')
  assert.equal(options.cliPath, '/c')
  path = undefined
  assert.equal(options.cliPath, undefined)
})
