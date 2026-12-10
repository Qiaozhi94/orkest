import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ORKEST_PANEL_KEY, RESERVED_PANEL_KEYS, assertPanelKey } from '../src/client/panel-key.ts'

test('panel key: the Orkest key is stable and never the reserved conversation key', () => {
  assert.equal(ORKEST_PANEL_KEY, 'orkest-workbench')
  assert.notEqual(ORKEST_PANEL_KEY, 'conversation')
  assert.ok(
    !RESERVED_PANEL_KEYS.includes(ORKEST_PANEL_KEY),
    `${ORKEST_PANEL_KEY} must not be a reserved key`,
  )
})

test('panel key: registering the reserved conversation key throws', () => {
  assert.throws(() => assertPanelKey('conversation'), /reserved/u)
})

test('panel key: the Orkest key is accepted', () => {
  assert.doesNotThrow(() => assertPanelKey(ORKEST_PANEL_KEY))
})
