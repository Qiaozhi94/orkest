/**
 * F038 T005（`IR-002` / `F038-DOC-001`）—— 审批「当前档」的解析登记制：
 * 交付冻结 / 审批请求判定 / 卡片信息 / 动作校验 / 旧进程提示一律经共享入口 `tierOfScope` / `tierOfExecution`；
 * `DEFAULT_APPROVAL_TIER` 的兜底只允许出现在入口与「创建时定档」（createTask / linkToNewTask）处，别处不得自行兜底。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const SRC = new URL('../src/', import.meta.url)
const files = readdirSync(SRC).filter(f => f.endsWith('.ts'))
const sourceOf = (f: string) => readFileSync(new URL(f, SRC), 'utf8')
/** 剥掉注释与字符串外的说明性内容，避免「注释里提一句 tierOfScope」绕过结构断言（F038-CODE-004）。 */
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1')

/**
 * 允许直接用 `DEFAULT_APPROVAL_TIER` 的文件：入口 + 创建时定档 + F013 的 `Config.approval.defaultTier` schema 缺省
 * （`config.ts`：配置项的缺省值，不解读任何已有记录的档；新建读默认档的登记见 `default-tier-registry.test.ts`，#49）。
 */
const ALLOWED_DEFAULT = ['approval-effects.ts', 'config.ts', 'room-lifecycle.ts', 'tasks.ts']

/** 必须经共享入口解析当前档的消费方（`approval-effects.ts` 是入口本身，单独豁免兜底检查）。 */
const CONSUMERS = ['approval-effects.ts', 'approval-intake.ts', 'approval-card-info.ts', 'delivery.ts', 'wiring.ts']

test('DEFAULT_APPROVAL_TIER 只在共享入口与创建时定档处出现（剥注释）', () => {
  const hits = files.filter(f => stripComments(sourceOf(f)).includes('DEFAULT_APPROVAL_TIER')).sort()
  assert.deepEqual(hits, [...ALLOWED_DEFAULT].sort())
})

test('消费方经共享入口解析当前档；既不引旧 tierOf，也不自行兜底（剥注释）', () => {
  for (const f of CONSUMERS) {
    const src = stripComments(sourceOf(f))
    // 查**调用点**而非 import 文本：只保留 import、不调用（或调用后丢弃）的消费方也不算（F038-CODE-004 变异 d）。
    assert.match(src.replace(/^import .*$/gmu, ''), /\btierOf(?:Scope|Execution)\s*\(/u, `${f} 没有调用共享入口`)
    assert.doesNotMatch(src, /tierOf\b/u, `${f} 仍在用旧的 tierOf`)
  }
  for (const f of CONSUMERS.filter(f => f !== 'approval-effects.ts')) {
    const src = stripComments(sourceOf(f))
    assert.doesNotMatch(src, /DEFAULT_APPROVAL_TIER|taskApprovalTier|['"]standard['"]/u, `${f} 自行兜底当前档（应经共享入口）`)
  }
})
