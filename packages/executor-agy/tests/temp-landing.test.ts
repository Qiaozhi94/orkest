/**
 * F047-CODE-022（代码检视，同一判据第三次修补后按协议「先锁不变量」）——严格档临时目录判定的落点必须与内核解析一致：
 * `landingPathOf(p)` 等于「往 p 真正写一次之后 `realpathSync.native(p)`」。场景覆盖 011 / 021 / 022 与 Round 4 的 (A)(B) 两种形态：
 * 目录链接、`..` 跟在链接之后、链接文本自身经过目录链接再带 `..`、悬空链接、链接链、(C) 不存在的一级之后经 `..` 回到存在目录再遇链接
 * （内核侧先 `mkdir -p` 父目录再写）。全部建在一个 mkdtemp 根里，不写用户家目录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const mod = async (): Promise<{ landingPathOf(path: string): string | undefined; isTempPath(path: string): boolean }> =>
  await import('../src/forbidden.ts') as never

test('F047-CODE-022 不变量：落点与内核解析一致（逐个场景先算落点、再真实写入后取 realpathSync.native 对照）', async () => {
  const { landingPathOf } = await mod()
  assert.equal(typeof landingPathOf, 'function', 'forbidden.ts 导出 landingPathOf')
  const R = mkdtempSync(join(tmpdir(), 'f047-landing-'))
  try {
    for (const d of ['a/b', 'p/q', 'out', 'elsewhere']) mkdirSync(join(R, d), { recursive: true })
    symlinkSync(join(R, 'elsewhere'), join(R, 'absout')) // (C) 用：不存在的一级之后经 .. 回到存在目录、再遇链接
    symlinkSync(join(R, 'p', 'q'), join(R, 'a', 'b', 'd')) // 目录链接（绝对）
    symlinkSync('p/q', join(R, 'rel')) // 目录链接（相对）
    writeFileSync(join(R, 'out', 'existing.txt'), 'x')
    symlinkSync('out/existing.txt', join(R, 'e')) // 指向已存在文件
    symlinkSync('a/b/d/../../out/viaA.txt', join(R, 'gA')) // (A) 链接文本先经目录链接再带 ..
    symlinkSync('../../out/dangle.txt', join(R, 'p', 'q', 'l')) // 悬空，相对于真实目录 p/q
    symlinkSync('c2', join(R, 'c1'))
    symlinkSync('out/chain.txt', join(R, 'c2')) // 链接链
    const cases = [
      join(R, 'out', 'plain.txt'),
      join(R, 'a', 'b', 'd', 'new.txt'),
      `${R}/a/b/d/../viaB.txt`, // (B) 输入路径含目录链接 + ..（不能用 path.join：它按字面折叠 ..，场景就测不到了）
      `${R}/rel/../viaRel.txt`,
      join(R, 'e'),
      join(R, 'gA'),
      join(R, 'a', 'b', 'd', 'l'), // 022 原场景：经目录链接到达的悬空链接
      join(R, 'c1'),
      `${R}/nx4/../absout/f14`, // (C) nx4 不存在：写入前先 mkdir -p（写入工具常这样建父目录）
    ]
    for (const p of cases) {
      const got = landingPathOf(p)
      mkdirSync(dirname(p), { recursive: true }) // 内核侧参照：先 mkdir -p 父目录再写（多数情形父目录已在，空操作）
      writeFileSync(p, 'w')
      assert.equal(got, realpathSync.native(p), `落点与内核不一致：${p.slice(R.length)}`)
    }
  } finally {
    rmSync(R, { recursive: true, force: true })
  }
})

test('F047-CODE-022：isTempPath 以落点判定；链接环 / 跳数过多与空路径不算临时目录', async () => {
  const { isTempPath, landingPathOf } = await mod()
  const R = mkdtempSync(join(tmpdir(), 'f047-landing-loop-'))
  try {
    symlinkSync('loop2', join(R, 'loop1'))
    symlinkSync('loop1', join(R, 'loop2'))
    assert.equal(landingPathOf(join(R, 'loop1', 'x')), undefined)
    assert.equal(isTempPath(join(R, 'loop1', 'x')), false)
    assert.equal(isTempPath(''), false)
    assert.equal(isTempPath(join(R, 'fresh.txt')), true, '正对照')
  } finally {
    rmSync(R, { recursive: true, force: true })
  }
})
