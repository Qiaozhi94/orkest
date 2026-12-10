/**
 * F013 T008：数值选项可以是固定值或现读的 getter（volatile 配置改了，消费方下一次使用时读到新值）。
 * 单独成文件，避免与 `config.ts`（引用各处缺省常量）成环。
 */
export type LiveNumber = number | (() => number)

export const liveValue = (v: LiveNumber): number => (typeof v === 'function' ? v() : v)
