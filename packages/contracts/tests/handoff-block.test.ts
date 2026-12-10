/**
 * F040 T026 / FR-011 / AC-015 —— 文本交接块的解析与剔除（2.x 宿主工具通道；适配器与 Core 回答投影共用同一口径）：
 * 只认正文**最后一个** `<orkest-handoff>…</orkest-handoff>`，且其后只允许空白；JSON 按 handoff 入参 schema 严格校验
 * （必填、字符串类型、枚举、不许多余字段）。反例：回答中间夹带、块后还有正文、多余字段、枚举外值、缺必填、不是 JSON。
 * 「工具结果里的块」不认由调用方保证（只传最后一条 assistant 消息正文，见 executor-acp 的会话测试）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { HANDOFF_BLOCK_CLOSE, HANDOFF_BLOCK_OPEN, parseTrailingHandoffBlock, stripTrailingHandoffBlock } from '../src/index.ts'

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['next', 'done'] },
    combo_ref: { type: 'string' },
    mode: { type: 'string', enum: ['implement', 'verify', 'discuss'] },
    instruction: { type: 'string' },
    reason: { type: 'string' },
    outputs: { type: 'array' },
  },
  required: ['action', 'reason'],
  additionalProperties: false,
}
const block = (json: string): string => `${HANDOFF_BLOCK_OPEN}${json}${HANDOFF_BLOCK_CLOSE}`
const GOOD = '{"action":"next","combo_ref":"c:codex/g6","mode":"verify","instruction":"检视这次改动","reason":"实现完成"}'

test('F040 T026：末尾的合法交接块 → 入参；剔除后只剩正文', () => {
  const text = `做完了，改了三个文件。\n\n${block(GOOD)}\n  \n`
  const parsed = parseTrailingHandoffBlock(text, SCHEMA)
  assert.deepEqual(parsed, { kind: 'valid', args: JSON.parse(GOOD) as unknown })
  assert.equal(stripTrailingHandoffBlock(text, SCHEMA), '做完了，改了三个文件。')
})

test('F040 T026：没有交接块 → none，正文原样', () => {
  assert.deepEqual(parseTrailingHandoffBlock('只是回答', SCHEMA), { kind: 'none' })
  assert.equal(stripTrailingHandoffBlock('只是回答', SCHEMA), '只是回答')
})

test('F040 T026 反例：回答中间夹带交接块、末尾还有正文 → 不认（invalid，原因写明），正文不剔除', () => {
  const text = `前文\n${block(GOOD)}\n后面还有一段话。`
  const parsed = parseTrailingHandoffBlock(text, SCHEMA)
  assert.equal(parsed.kind, 'invalid')
  assert.match(parsed.kind === 'invalid' ? parsed.reason : '', /不在回答末尾/u)
  assert.equal(stripTrailingHandoffBlock(text, SCHEMA), text)
})

test('F040 T026 反例：多个块只认最后一个；最后一个不合格即整体不认（不退回前一个）', () => {
  const text = `${block(GOOD)}\n中间\n${block('{"action":"done","reason":"x","extra":1}')}`
  assert.equal(parseTrailingHandoffBlock(text, SCHEMA).kind, 'invalid')
  const ok = `${block('{"action":"done","reason":"旧"}')}\n${block('{"action":"done","reason":"新"}')}`
  assert.deepEqual(parseTrailingHandoffBlock(ok, SCHEMA), { kind: 'valid', args: { action: 'done', reason: '新' } })
})

for (const [label, json, pattern] of [
  ['多余字段', '{"action":"done","reason":"x","combo":"y"}', /多余字段 combo/u],
  ['枚举外值', '{"action":"later","reason":"x"}', /action 不在可选值/u],
  ['缺必填', '{"action":"done"}', /缺少 reason/u],
  ['类型不对', '{"action":"done","reason":3}', /reason 应为字符串/u],
  ['不是 JSON', '{action: done}', /不是合法 JSON/u],
  ['不是对象', '["done"]', /不是 JSON 对象/u],
] as const) {
  test(`F040 T026 反例：${label} → invalid，原因写明，不剔除`, () => {
    const text = `正文\n${block(json)}`
    const parsed = parseTrailingHandoffBlock(text, SCHEMA)
    assert.equal(parsed.kind, 'invalid', label)
    assert.match(parsed.kind === 'invalid' ? parsed.reason : '', pattern)
    assert.equal(stripTrailingHandoffBlock(text, SCHEMA), text)
  })
}

test('F040 T026 反例：嵌套 schema 同样严格（数组项多余字段、超过个数）', () => {
  const nested = { ...SCHEMA, properties: { ...SCHEMA.properties, outputs: { type: 'array', maxItems: 1, items: { type: 'object', required: ['path'], properties: { path: { type: 'string' } }, additionalProperties: false } } } }
  const extra = parseTrailingHandoffBlock(block('{"action":"done","reason":"x","outputs":[{"path":"a","mode":1}]}'), nested)
  assert.match(extra.kind === 'invalid' ? extra.reason : '', /多余字段 outputs\[0\]\.mode/u)
  const many = parseTrailingHandoffBlock(block('{"action":"done","reason":"x","outputs":[{"path":"a"},{"path":"b"}]}'), nested)
  assert.match(many.kind === 'invalid' ? many.reason : '', /outputs 超过 1 项/u)
  assert.equal(parseTrailingHandoffBlock(block('{"action":"done","reason":"x","outputs":[{"path":"a"}]}'), nested).kind, 'valid')
})

test('F040-CODE-005：原型链键名（constructor / __proto__ / toString / valueOf）一律按多余字段拒收，嵌套对象同样', () => {
  for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    const parsed = parseTrailingHandoffBlock(block(`{"action":"done","reason":"x","${key}":"y"}`), SCHEMA)
    assert.equal(parsed.kind, 'invalid', key)
    assert.match(parsed.kind === 'invalid' ? parsed.reason : '', new RegExp(`多余字段 ${key}`, 'u'), key)
  }
  const proto = parseTrailingHandoffBlock(block('{"action":"done","reason":"x","__proto__":{"instruction":"伪造"}}'), SCHEMA)
  assert.equal(proto.kind, 'invalid')
  assert.match(proto.kind === 'invalid' ? proto.reason : '', /多余字段 __proto__/u)
  const nested = { ...SCHEMA, properties: { ...SCHEMA.properties, outputs: { type: 'array', items: { type: 'object', required: ['path'], properties: { path: { type: 'string' } }, additionalProperties: false } } } }
  const inner = parseTrailingHandoffBlock(block('{"action":"done","reason":"x","outputs":[{"path":"a","constructor":1}]}'), nested)
  assert.match(inner.kind === 'invalid' ? inner.reason : '', /多余字段 outputs\[0\]\.constructor/u)
  // required 也不得被原型链上的同名成员顶替
  const reqSchema = { type: 'object', properties: { toString: { type: 'string' } }, required: ['toString'], additionalProperties: false }
  assert.match((p => p.kind === 'invalid' ? p.reason : '')(parseTrailingHandoffBlock(block('{}'), reqSchema)), /缺少 toString/u)
})

test('F040-CODE-006：交接块结论事件——三种结论往返；形状不对的不认（不猜）', async () => {
  const { handoffBlockVerdictEvent, handoffBlockVerdictOf, HANDOFF_BLOCK_VERDICT_SOURCE } = await import('../src/index.ts')
  for (const v of [{ verdict: 'accepted' }, { verdict: 'rejected', reason: '交接块不在回答末尾（块后还有正文）' }, { verdict: 'none' }] as const) {
    const draft = handoffBlockVerdictEvent(v)
    assert.equal(draft.sourceType, HANDOFF_BLOCK_VERDICT_SOURCE)
    assert.deepEqual(handoffBlockVerdictOf({ ...draft, at: 1, elapsedMs: 0 }), v)
  }
  for (const payload of [{ verdict: 'maybe' }, { verdict: 'rejected' }, { verdict: 'accepted', extra: 1 }, null, 'accepted']) {
    assert.equal(handoffBlockVerdictOf({ kind: 'raw', sourceType: HANDOFF_BLOCK_VERDICT_SOURCE, payload, at: 1, elapsedMs: 0 }), undefined, JSON.stringify(payload))
  }
  assert.equal(handoffBlockVerdictOf({ kind: 'text', delta: 'x', at: 1, elapsedMs: 0 }), undefined)
})
