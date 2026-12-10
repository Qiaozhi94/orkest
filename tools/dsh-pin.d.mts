/** 见 dsh-pin.mjs：dsh 入口的唯一解析处与版本断言（F052 FR-003）。 */
export function pinnedDsh(root?: string): { version: string; cordis: string }
export function defaultDshSrc(version?: string, home?: string): string
export function dshSrcOf(env?: NodeJS.ProcessEnv): string
export function dshBinOf(env?: NodeJS.ProcessEnv): string
export function dshVersionsOf(bin: string): { dsh: string; cordis: string }
export function assertDshVersion(bin?: string, root?: string): { bin: string; dsh: string; cordis: string }
export function assertDshSrc(src?: string, root?: string): string
