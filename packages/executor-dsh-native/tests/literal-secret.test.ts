/**
 * F041-CODE-004（代码检视 Round 1）/ design §2.3 第 (1) 项 —— 字面密钥判定：写了字面密钥的 provider 只跳过它并写原因
 * （Orkest 不复制密钥，#9 的精神），不把它整段同步进私有 profile 补丁层。
 *
 * 除 `apiKey` 一类字段与 `Authorization` 一类请求头外，还须认出：
 * - 名字里带 key / token / secret / auth / password / signature（及 cookie / session / credential）任一词的请求头，不分大小写
 *   （`Ocp-Apim-Subscription-Key`、`X-Auth`……）；
 * - `baseURL` 等 URL 字符串里的查询参数（`?key=`、`api_key=`、`token=`、`sig=`、`signature=`、`access_token=`……）与 URL 里的用户名口令。
 * 原因文案只用 {@link LITERAL_KEY_REASON}，不带任何值；`!!js` 表达式、`apiKeyEnv` 引用名、普通请求头与普通查询参数不算。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { JsExpr, LITERAL_KEY_REASON, hasLiteralSecret, routesOf } from '../src/index.ts'
import type { DumpRow } from '../src/index.ts'

const BASE = { api: 'openai-completions', baseURL: 'https://llm.example.invalid/v1', apiKeyEnv: 'EXAMPLE_KEY', models: [{ id: 'm' }] }

const LEAKY: [string, Record<string, unknown>][] = [
  ['Ocp-Apim-Subscription-Key 请求头', { ...BASE, headers: { 'Ocp-Apim-Subscription-Key': 'VAL-1' } }],
  ['X-Auth 请求头', { ...BASE, headers: { 'X-Auth': 'VAL-2' } }],
  ['x-goog-api-key（小写）', { ...BASE, headers: { 'x-goog-api-key': 'VAL-3' } }],
  ['X-Access-Token', { ...BASE, headers: { 'X-Access-Token': 'VAL-4' } }],
  ['X-Client-Secret', { ...BASE, headers: { 'X-Client-Secret': 'VAL-5' } }],
  ['X-PASSWORD（大写）', { ...BASE, headers: { 'X-PASSWORD': 'VAL-6' } }],
  ['X-Request-Signature', { ...BASE, headers: { 'X-Request-Signature': 'VAL-7' } }],
  ['Proxy-Authorization', { ...BASE, headers: { 'Proxy-Authorization': 'Basic VAL-8' } }],
  ['baseURL ?key=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?key=VAL-9' }],
  ['baseURL api_key=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?api-version=2024-02-01&api_key=VAL-10' }],
  ['baseURL token=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?token=VAL-11' }],
  ['baseURL sig=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?sv=2024&sig=VAL-12' }],
  ['baseURL signature=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?Signature=VAL-13' }],
  ['baseURL access_token=', { ...BASE, baseURL: 'https://llm.example.invalid/v1?access_token=VAL-14' }],
  ['baseURL 用户名口令', { ...BASE, baseURL: 'https://user:VAL-15@llm.example.invalid/v1' }],
]

const CLEAN: [string, Record<string, unknown>][] = [
  ['只有 apiKeyEnv 引用', BASE],
  ['普通请求头', { ...BASE, headers: { 'anthropic-version': '2023-06-01', 'X-Title': 'Orkest', 'HTTP-Referer': 'https://example.invalid' } }],
  ['普通查询参数', { ...BASE, baseURL: 'https://llm.example.invalid/openai/deployments/d1?api-version=2024-02-01' }],
  ['带凭据名的请求头取 !!js 表达式', { ...BASE, headers: { 'X-Auth': new JsExpr('process.env.X_AUTH') } }],
  ['baseURL 是 !!js 表达式', { ...BASE, baseURL: new JsExpr('process.env.BASE_URL') }],
  ['带凭据名的查询参数为空', { ...BASE, baseURL: 'https://llm.example.invalid/v1?key=' }],
]

test('字面密钥：自定义凭据请求头（名字带 key / token / secret / auth / password / signature，不分大小写）与 baseURL 查询参数 / 用户名口令都算', () => {
  for (const [label, profile] of LEAKY) assert.equal(hasLiteralSecret(profile), true, label)
})

test('不算字面密钥：apiKeyEnv 引用、普通请求头与查询参数、!!js 表达式、空值', () => {
  for (const [label, profile] of CLEAN) assert.equal(hasLiteralSecret(profile), false, label)
})

test('routesOf：带这些字面密钥的 provider 只跳过它（原因只用 LITERAL_KEY_REASON、不带值），其余 provider 照常同步', () => {
  const providers = Object.fromEntries([['clean', BASE], ...LEAKY.map(([, profile], i) => [`leak${String(i)}`, profile])])
  const rows: DumpRow[] = [
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', disabled: false, config: { providers } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', disabled: false, config: { provider: 'clean', model: 'm' } },
  ]
  const routes = routesOf(rows)
  assert.deepEqual(Object.keys(routes.providers), ['clean'])
  assert.deepEqual(routes.skipped.map(s => s.provider), LEAKY.map((_, i) => `leak${String(i)}`))
  for (const s of routes.skipped) assert.equal(s.reason, LITERAL_KEY_REASON)
  assert.doesNotMatch(JSON.stringify(routes), /VAL-\d+/u, '同步结果与原因里没有任何密钥值')
})
