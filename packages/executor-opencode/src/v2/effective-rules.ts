/**
 * OpenCode 2.x 审批注入的生效核验（F040-CODE-001）：按 2.1.1 的语义推出注入所在文档（`OPENCODE_CONFIG_CONTENT`）里每个注入 agent 的
 * 最终规则，判定受管动作的结论，不过即 fail closed——2.x 没有 1.x 的 `agent list` 规则表，这是补回来的「预测规则表」。
 *
 * 2.1.1 语义（二进制逆向，证据见 FIX-log-F040 CODE-001）：
 * - 每个配置来源是一份**独立文档**，各自转成有序规则再按文档次序拼接（不做跨文档深合并）：
 *   私有配置目录（markdown agent）→ `OPENCODE_CONFIG` → `OPENCODE_CONFIG_CONTENT` → `/etc/opencode`。注入在 content 里，
 *   之前的文档压不过它；之后只有 `/etc/opencode`（存在即不可用，见 `launch.ts`）。
 * - 一份文档的全局规则 = `tools` 规则 → `permission` 规则 → `permissions` 数组；agent 规则在全局之后按文档追加
 *   （legacy 写法：同一个 Map 里先 `tools` 后 `permission`，同名键留在原位只改值）。
 * - 判定 = 最后一条 action 与 resource 都匹配的规则（`findLast`）；匹配是全锚定 glob（`*` → `.*`，`?` → `.`，区分大小写，
 *   以「 *」结尾时空格及其后可省）；没有匹配 = ask。键名别名：`bash` → `shell`、`task` → `subagent`、`write` / `patch` → `edit`。
 * - `execute`（Code Mode）不走审批，只看可见性：最后一条匹配 `execute` 的规则是 resource `*` 且 deny 才隐藏。
 */

export interface Rule {
  readonly action: string
  readonly resource: string
  readonly effect: string
}

const ALIAS: Readonly<Record<string, string>> = { bash: 'shell', task: 'subagent', write: 'edit', patch: 'edit' }
export const aliasOf = (key: string): string => ALIAS[key] ?? key

/** 2.1.1 的通配匹配（`Eb`）。 */
export function globMatch(value: string, pattern: string): boolean {
  let source = pattern.replaceAll('\\', '/').replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*').replace(/\?/gu, '.')
  if (source.endsWith(' .*')) source = `${source.slice(0, -3)}( .*)?`
  return new RegExp(`^${source}$`, 'su').test(value.replaceAll('\\', '/'))
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `permission` 的值 → 规则（字符串 = 全部动作；对象按键序，值为字符串或「resource → effect」对象）。 */
export function permissionRules(value: unknown): Rule[] {
  if (typeof value === 'string') return [{ action: '*', resource: '*', effect: value }]
  if (!isObject(value)) return []
  return Object.entries(value).flatMap(([key, v]): Rule[] => {
    if (typeof v === 'string') return [{ action: aliasOf(key), resource: '*', effect: v }]
    return isObject(v) ? Object.entries(v).filter(([, e]) => typeof e === 'string').map(([resource, e]) => ({ action: aliasOf(key), resource, effect: e as string })) : []
  })
}

/** 全局 `tools` → 规则（true = allow，false = deny）。 */
export function toolsRules(value: unknown): Rule[] {
  if (!isObject(value)) return []
  return Object.entries(value).filter(([, b]) => typeof b === 'boolean').map(([key, b]) => ({ action: aliasOf(key), resource: '*', effect: b === true ? 'allow' : 'deny' }))
}

/** legacy agent 条目 → 规则：同一个 Map 先放 `tools`（write / patch 记作 edit）再放 `permission`，同名键留原位只改值。 */
export function agentRules(entry: Readonly<Record<string, unknown>>): Rule[] {
  const map = new Map<string, unknown>()
  if (isObject(entry['tools'])) for (const [key, b] of Object.entries(entry['tools'])) if (typeof b === 'boolean') map.set(key === 'write' || key === 'patch' ? 'edit' : key, b ? 'allow' : 'deny')
  const permission = typeof entry['permission'] === 'string' ? { '*': entry['permission'] } : entry['permission']
  if (isObject(permission)) for (const [key, v] of Object.entries(permission)) map.set(key, v)
  return [...map].flatMap(([key, v]) => permissionRules({ [key]: v }))
}

/** 一份文档的全局规则（tools → permission；`permissions` 数组由调用方拒收，这里不读）。 */
export function documentRules(doc: Readonly<Record<string, unknown>>): Rule[] {
  return [...toolsRules(doc['tools']), ...permissionRules(doc['permission'])]
}

/** 最后一条匹配的规则的结论；没有匹配 = undefined（真实判定会落到更早的文档，这里不猜）。 */
export function effectOf(rules: readonly Rule[], action: string, resource: string): string | undefined {
  return rules.findLast(r => globMatch(action, r.action) && globMatch(resource, r.resource))?.effect
}

/** `execute` 是否隐藏：最后一条匹配它的规则是 resource `*` 且 deny。 */
export function executeHidden(rules: readonly Rule[]): boolean {
  const last = rules.findLast(r => globMatch('execute', r.action))
  return last?.resource === '*' && last.effect === 'deny'
}

/** 受管动作与样例 resource（任一 resource 不是 ask / deny 即不通过）。 */
const MANAGED: readonly { readonly action: string; readonly allowed: readonly string[]; readonly resources: readonly string[] }[] = [
  { action: 'shell', allowed: ['ask', 'deny'], resources: ['*', 'echo hi', 'git status', 'rm -rf /'] },
  { action: 'edit', allowed: ['ask', 'deny'], resources: ['*', 'src/a.ts', '/etc/passwd'] },
  { action: 'webfetch', allowed: ['ask', 'deny'], resources: ['*', 'https://example.com'] },
  { action: 'orkest_handoff', allowed: ['ask', 'deny'], resources: ['*'] },
  { action: 'subagent', allowed: ['deny'], resources: ['*', 'general', 'explore'] },
]

/**
 * 核验注入所在文档：每个注入 agent 的受管动作都是 ask / deny（subagent 必须 deny）、`execute` 隐藏。
 * 只看 content 里该 agent **自己**的规则：真实规则表里排在它前面的是各文档的全局规则与更早文档（用户配置文件）的同名 agent 规则，
 * content 的 agent 规则排最后——在它里面找不到匹配就意味着结论由更早的、Orkest 管不到的规则决定，按不通过处理。
 * @param content - 最终下发的 `OPENCODE_CONFIG_CONTENT`（已含调用方内容与注入）。
 * @param agents - 注入名单。
 * @returns 不通过的原因（点名 agent、动作、resource 与结论）；通过 = undefined。
 */
export function verifyInjectedContent(content: Readonly<Record<string, unknown>>, agents: readonly string[]): string | undefined {
  const agentMap = isObject(content['agent']) ? content['agent'] : {}
  for (const name of agents) {
    const entry = agentMap[name]
    const rules = isObject(entry) ? agentRules(entry) : []
    for (const m of MANAGED) {
      for (const resource of m.resources) {
        const effect = effectOf(rules, m.action, resource)
        if (effect === undefined) return `agent「${name}」的 ${m.action}（${resource}）在注入里没有规则覆盖，结论会落到更早的配置`
        if (!m.allowed.includes(effect)) return `agent「${name}」的 ${m.action}（${resource}）在合并后的配置里最终为 ${effect}，应为 ${m.allowed.join(' / ')}`
      }
    }
    if (!executeHidden(rules)) return `agent「${name}」的 Code Mode（execute）在合并后的配置里没有被关闭`
  }
  return undefined
}
