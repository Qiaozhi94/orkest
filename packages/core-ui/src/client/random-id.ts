/**
 * 浏览器侧生成 UUID v4（幂等键、草稿 id、登录会话 id 等）。
 *
 * `crypto.randomUUID` 只在安全上下文（HTTPS、localhost）提供：经明文 http 的 tailnet / 局域网地址打开时它不存在，
 * 直接调用会让渲染中的座位崩溃、整片空白（BUG-20261130002）。`crypto.getRandomValues` 不受此限，没有 `randomUUID` 时用它拼 v4。
 * 浏览器侧源码不得直接调用 `crypto.randomUUID()`（`tests/insecure-context-id.test.ts` 结构断言）。
 */
export function randomId(): string {
  const c = globalThis.crypto
  if (typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = c.getRandomValues(new Uint8Array(16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
