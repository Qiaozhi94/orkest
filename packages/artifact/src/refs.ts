/**
 * Artifact 引用：`artifact:<id>@<rev>`（持久，派工 / 验收只收这种）与 `artifact:<id>`（浮动，只供交互读取，解析到当前 revision）。
 */
export const ARTIFACT_REF_SCHEME = 'artifact'

const REF = /^artifact:(art_[0-9a-f]{20})(?:@([1-9]\d{0,9}))?$/u

export function artifactRefOf(artifactId: string, rev?: number): string {
  return rev === undefined ? `${ARTIFACT_REF_SCHEME}:${artifactId}` : `${ARTIFACT_REF_SCHEME}:${artifactId}@${String(rev)}`
}

/** 解析引用；形状不对返回 undefined。`rev` 缺省 = 浮动引用。 */
export function parseArtifactRef(ref: string): { readonly artifactId: string; readonly rev?: number } | undefined {
  const match = REF.exec(ref)
  if (match === null) return undefined
  const artifactId = match[1] as string
  return match[2] === undefined ? { artifactId } : { artifactId, rev: Number(match[2]) }
}
