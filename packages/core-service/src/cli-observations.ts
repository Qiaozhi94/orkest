/**
 * F055-CODE-013：账号观测身份（已上报邮箱、脱敏本地端点）与只读 Skill 诊断观测（区分主机/项目范围并按权限裁剪）。
 */

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { cliFamilyOfExecutor } from '@qiaozhi/orkest-contracts'
import type { CliSkillObservationView } from '@qiaozhi/orkest-contracts'
import type { CoreStore } from '@qiaozhi/orkest-core-storage'

import type { RuntimeAccessMode } from './cli-permissions.ts'

export interface AccountIdentityObservation {
  readonly email?: string
  readonly endpointUrl?: string
}

export interface CliObservationsPort {
  accountIdentityOf?(executorId: string): AccountIdentityObservation | undefined
  skillsOf?(familyId: string): readonly CliSkillObservationView[]
}

/** 脱敏端点地址：仅保留安全协议、主机、端口与路径，严格剥离 userinfo、query 与 fragment。 */
export function sanitizeEndpointUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/u, parsed.pathname === '/' ? '' : '/')
  } catch {
    return undefined
  }
}

/** 按权限模式裁剪只读 Skill 观测：readonly 下绝不暴露主机或项目绝对路径。 */
export function applyAccessModeToSkills(
  skills: readonly CliSkillObservationView[],
  accessMode: RuntimeAccessMode,
): readonly CliSkillObservationView[] {
  if (accessMode !== 'readonly') return skills
  return skills.map(s => ({
    name: s.name,
    scope: s.scope,
    ...(s.projectId === undefined ? {} : { projectId: s.projectId }),
    sourceLabel: s.scope === 'host' ? '主机只读观测' : (s.projectId === undefined ? '项目级只读观测' : `项目 ${s.projectId}`),
    loaded: s.loaded,
  }))
}

interface AdapterObservationLike {
  readonly executorId: string
  readonly auth?: { readonly email?: string; readonly account?: string }
  readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[]
  readonly loadedSkills?: readonly string[]
}

function scanSkillDir(
  dir: string,
  scope: 'host' | 'project',
  sourcePrefix: string,
  loadedSkillNames: ReadonlySet<string>,
  projectId?: string,
): CliSkillObservationView[] {
  if (!existsSync(dir)) return []
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    const out: CliSkillObservationView[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      if (!existsSync(join(dir, ent.name, 'SKILL.md'))) continue
      out.push({
        name: ent.name,
        scope,
        ...(projectId === undefined ? {} : { projectId }),
        sourceLabel: `${sourcePrefix}/${ent.name}`,
        // F055-CODE-013：仅目录存在 SKILL.md 只代表可发现（loaded: false），只有具备实际加载证据时才标 loaded: true
        loaded: loadedSkillNames.has(ent.name),
      })
    }
    return out
  } catch {
    return []
  }
}

const FAMILY_PROJECT_SKILL_DIRS: Readonly<Record<string, readonly string[]>> = {
  codex: ['.agents/skills', '.codex/skills'],
  'claude-code': ['.claude/skills'],
  agy: ['.gemini/skills', '.agents/skills'],
  opencode: ['.agents/skills'],
  zcode: ['.agents/skills'],
  'dsh-native': ['.agents/skills'],
}

/** 从最近一次探测结果与已登记项目工作区构造只读诊断观测源。 */
export function createHostObservationsPort(deps: {
  readonly store: CoreStore
  readonly getAdapters: () => readonly AdapterObservationLike[]
  readonly getProfileDir?: () => string | undefined
}): CliObservationsPort {
  return {
    accountIdentityOf(executorId) {
      const hit = deps.getAdapters().find(a => a.executorId === executorId)
      if (hit === undefined) return undefined
      const rawEmail = hit.auth?.email ?? (typeof hit.auth?.account === 'string' && hit.auth.account.includes('@') ? hit.auth.account : undefined)
      const endpointItem = hit.effectiveConfig?.find(c => /端点|endpoint|base.?url/i.test(c.label))
      const endpointUrl = sanitizeEndpointUrl(endpointItem?.value)
      if (rawEmail === undefined && endpointUrl === undefined) return undefined
      return {
        ...(rawEmail === undefined ? {} : { email: rawEmail }),
        ...(endpointUrl === undefined ? {} : { endpointUrl }),
      }
    },
    skillsOf(familyId) {
      const loadedNames = new Set<string>()
      for (const a of deps.getAdapters()) {
        if (cliFamilyOfExecutor(a.executorId) !== familyId) continue
        for (const name of a.loadedSkills ?? []) loadedNames.add(name)
      }
      const out: CliSkillObservationView[] = []
      const profileDir = deps.getProfileDir?.()
      if (profileDir !== undefined) {
        out.push(...scanSkillDir(join(profileDir, 'skills'), 'host', 'profile/skills', loadedNames))
      }
      const relDirs = FAMILY_PROJECT_SKILL_DIRS[familyId] ?? ['.agents/skills']
      const projTitleById = new Map(deps.store.list('projects').map(p => [p.project_id, p.title]))
      for (const repo of deps.store.list('repo_refs')) {
        if (repo.removed_at !== undefined) continue
        const root = repo.resolved_path
        if (typeof root !== 'string' || root.length === 0) continue
        const label = projTitleById.get(repo.project_id) ?? repo.display_name ?? repo.project_id
        for (const rel of relDirs) {
          out.push(...scanSkillDir(join(root, rel), 'project', `${label}:${rel}`, loadedNames, repo.project_id))
        }
      }
      return out
    },
  }
}
