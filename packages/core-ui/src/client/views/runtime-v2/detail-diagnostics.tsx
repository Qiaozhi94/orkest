/**
 * F055 T007 / T009 / T010（FR-005 / AC-005 / AC-007）：
 * CLI 详情页板块④「配置、能力位、工具与 Skill」（默认折叠、离线自动展开），
 * 复用既有 `CapabilityTable`、原生状态模型与只读 Skill + 置灰管理入口（v0.2 F024 承接）。
 */
import { useState } from 'react'
import { Button, DisclosureRow, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RuntimeView } from '@qiaozhi/orkest-core-service/types'

import { CapabilityTable } from '../runtime/capability-table.tsx'
import { NATIVE_MEMBER_COPY, nativePageOf } from '../runtime/native-member-model.ts'
import { clockOf, observedNotesOf, resetAtTextOf, toolFactsOf, toolSectionOf } from '../runtime/runtime-model.ts'
import type { RuntimeFamilyItem } from './model.ts'

export interface DetailDiagnosticsV2Props {
  readonly view: RuntimeView
  readonly family: RuntimeFamilyItem
  readonly activeExecutorId?: string
  readonly checking: boolean
  readonly onRecheck: (executorId?: string) => void
  readonly onOpenPlugins: (pkg?: string) => void
  readonly onOpenSettings: () => void
}

export function DetailDiagnosticsV2({
  view, family, activeExecutorId, checking, onRecheck, onOpenPlugins, onOpenSettings,
}: DetailDiagnosticsV2Props) {
  const [diagOpen, setDiagOpen] = useState(() => family.group !== 'online')
  const nativeModel = family.isNative ? nativePageOf(view) : undefined
  const shownExecutors = activeExecutorId !== undefined && family.executors.some(e => e.executorId === activeExecutorId)
    ? family.executors.filter(e => e.executorId === activeExecutorId)
    : family.executors

  return (
    <section data-rt-diagnostics-section={family.familyId} data-runtime-diagnostics="" className="rt2-card">
      <DisclosureRow
        icon={<Tag tone="neutral">诊断与能力</Tag>}
        title="配置、能力位、工具与 Skill"
        open={diagOpen}
        expandable
        onToggle={() => { setDiagOpen(v => !v) }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 12 }}>
          {nativeModel !== undefined && (
            <div className="rt2-kv">
              <span className="rt2-muted">原生运行态</span>
              <span data-native-status="">{nativeModel.state === 'available' ? nativeModel.statusText : '不可用'}</span>
              {nativeModel.state === 'available' && (
                <>
                  <span className="rt2-muted">接入方式</span>
                  <span data-native-access="">{NATIVE_MEMBER_COPY.access}</span>
                </>
              )}
              {nativeModel.state === 'unavailable' && (
                <>
                  <span className="rt2-muted">不可用原因</span>
                  <span data-native-unavailable-why="">{nativeModel.reason}</span>
                  <span className="rt2-muted">处理办法</span>
                  <span data-native-fix="">{nativeModel.fix}</span>
                </>
              )}
              <span className="rt2-muted">宿主配置</span>
              <div><Button variant="outline" size="sm" onClick={onOpenSettings}>去宿主设置 →</Button></div>
            </div>
          )}

          {shownExecutors.map(e => {
            const tools = toolSectionOf(e)
            const source = e.observedToolsSource
            return (
              <div key={e.executorId} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {observedNotesOf(e).map(n => <p key={n.label} data-observed-note="" className="rt2-meta">⚠ {n.label}：本次派工撞到额度上限，{resetAtTextOf(n.resetsAt)} 恢复</p>)}
                <div className="rt2-kv">
                  <span className="rt2-muted">执行器 / 版本</span>
                  <span>{e.executorId} · {e.version ?? '— · 未上报版本'}</span>
                  <span className="rt2-muted">CLI 路径</span>
                  <div data-config-item="cli-path" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>{e.cliPath ?? '—'}</span>
                    <Button variant="outline" size="sm" data-config-jump={e.executorId} onClick={() => { onOpenPlugins(family.pluginPackage) }}>去配置 →</Button>
                  </div>
                  <span className="rt2-muted">工具观测</span>
                  <div>
                    {tools.empty === undefined ? (
                      <>
                        <div data-tool-scope="" className="rt2-muted">{tools.heading}{tools.note === undefined ? '' : ` · ${tools.note}`}</div>
                        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
                          <span data-tool-list="builtin" className="rt2-muted">CLI 内置：{tools.builtin.join('、') || '没有观测到'}</span>
                          <span data-tool-list="mcp" className="rt2-muted">MCP：{tools.mcp.join('、') || '没有观测到'}</span>
                        </div>
                        <div data-tool-observed="" className="rt2-muted">观测于 {clockOf(tools.observedAt)}{source === undefined ? '' : ` · 来源会话：${source.title || '未命名'} · ${source.comboLabel}`}</div>
                      </>
                    ) : <span data-tool-scope="" className="rt2-muted">{tools.empty}</span>}
                    {toolFactsOf(e.executorId).map(f => <div key={f} data-tool-fact="" className="rt2-muted">ⓘ {f}</div>)}
                  </div>
                  <span className="rt2-muted">Skill（只读）</span>
                  <div data-rt-skills-section={family.familyId} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {family.skills.length === 0 ? (
                      <span className="rt2-muted">当前未观测到可发现或已加载的主机或项目 Skill</span>
                    ) : family.skills.map(s => (
                      <div key={`${s.scope}:${s.projectId ?? ''}:${s.name}`} data-rt-skill-item={s.name} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 12 }}>{s.name}</strong>
                        <Tag tone="quiet">{s.scope === 'host' ? '主机' : '项目'}</Tag>
                        <Tag tone={s.loaded ? 'success' : 'neutral'}>{s.loaded ? '已加载' : '目录发现'}</Tag>
                        <span className="rt2-muted">{s.sourceLabel}</span>
                      </div>
                    ))}
                    <div>
                      <Button variant="outline" size="sm" disabled className="rt2-disabled" title="规划中：Skill 编辑与按需下发将在后续版本开放">管理 Skill（后续版本开放）</Button>
                    </div>
                  </div>
                </div>
                <CapabilityTable executorId={e.executorId} table={e.capabilityTable} onRecheck={() => { onRecheck(e.executorId) }} checking={checking} />
              </div>
            )
          })}

          {family.executors.length === 0 && (
            <div className="rt2-kv">
              <span className="rt2-muted">插件配置</span>
              <div>
                <Button variant="outline" size="sm" data-config-jump={family.familyId} onClick={() => { onOpenPlugins(family.pluginPackage) }}>去插件管理 →</Button>
              </div>
              <span className="rt2-muted">Skill（只读）</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="rt2-muted">当前家族未加载，暂无主机 Skill 观测</span>
                <Button variant="outline" size="sm" disabled className="rt2-disabled" title="规划中：Skill 编辑与按需下发将在后续版本开放">管理 Skill（后续版本开放）</Button>
              </div>
            </div>
          )}
        </div>
      </DisclosureRow>
    </section>
  )
}
