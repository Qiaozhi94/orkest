/**
 * F013 T010（`FR-005`、`IR-003`）—— 插件配置的现读小工具（库包，插件可值导入，不违反 #5）。
 *
 * dsh 设置只写 volatile 字段；volatile 字段在插件里是带 `.get()` 的引用，未经 schema 的调用方（测试、旧代码）给的是普通值。
 * {@link configValue} 两种都读成值。{@link withLive} 给适配器选项对象挂上取值时现读的 getter：适配器在使用时读 `options.x`，
 * 设置里改了就在下一次探测 / 拉起读到新值，适配器的选项类型不变。**不要展开（`...`）这样的对象**——展开会把 getter 定格成当时的值。
 */

/** 读 volatile 引用或普通值。 */
export function configValue<T>(v: unknown): T | undefined {
  if (typeof v === 'object' && v !== null && typeof (v as { get?: unknown }).get === 'function') return (v as { get(): T | undefined }).get()
  return v as T | undefined
}

/**
 * 在 `base` 上为 `getters` 的每个键定义可枚举的取值器（值为 undefined 时读到 undefined）。返回同一个对象。
 * @param base - 选项对象（固定字段，如 runner）。
 * @param getters - 现读字段。
 */
export function withLive<B extends object, G extends Record<string, () => unknown>>(base: B, getters: G): B & { readonly [K in keyof G]: ReturnType<G[K]> } {
  for (const [key, get] of Object.entries(getters)) Object.defineProperty(base, key, { get, enumerable: true, configurable: true })
  return base as B & { readonly [K in keyof G]: ReturnType<G[K]> }
}
