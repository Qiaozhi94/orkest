/**
 * F013 T020（`FR-005`；design §6「执行器」）——「执行器」设置页：顶部去 dsh 插件面板启停 / 安装；共享层与本机运行时一组；
 * 每个在服务的执行器一组。路径项旁并列 runner 的 `cliPaths.<id>` 与「哪一项生效」；目录字段只读（值取运行时视图）。
 * 页内订阅描述镜像，按在服务的命名空间增减分组（`whileServed` 只注册一次，DOC-008）。
 * @module @qiaozhi/orkest-core-ui/client/settings/executors-section
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'

import { T, muted, stateBox } from '../views/styles.ts'
import {
  EXECUTORS_COPY, EXECUTOR_ROWS_BUNDLE, RUNNER_NS, fieldTextOf, fieldWriteOf, pathPrecedenceOf, readonlyValueOf, runnerPathOf, servedGroupsOf,
} from './executors-model.ts'
import type { FieldSpec, GroupSpec } from './executors-model.ts'
import { FieldRow, useFieldWrite } from './field-row.tsx'
import type { FormSnapshotLike } from './settings-host.ts'
import type { SectionDeps } from './install-settings.ts'

type RuntimeRows = readonly { readonly executorId: string; readonly effectiveConfig?: readonly { readonly label: string; readonly value: string }[] }[]

function useForm(deps: SectionDeps, ns: string): FormSnapshotLike {
  const form = deps.forms.get(ns)
  return useSyncExternalStore(form.subscribe.bind(form), form.getSnapshot.bind(form))
}

/** 运行时视图里各执行器的生效值（只读目录用）；读不到为空清单。 */
function useRuntimeRows(deps: SectionDeps): RuntimeRows {
  const session = useSyncExternalStore(deps.connection.subscribe, deps.connection.get)
  const [rows, setRows] = useState<RuntimeRows>([])
  useEffect(() => {
    if (session === undefined) return
    let live = true
    session.api.runtimeView().then(v => { if (live) setRows(v.executors) }, () => undefined)
    return () => { live = false }
  }, [session])
  return rows
}

/** 一个可写字段：失焦即写（没变不写、留空清除）。 */
function TextField({ deps, id, ns, path, field, snap, current, extra }: { deps: SectionDeps; id: string; ns: string; path: readonly string[]; field: Pick<FieldSpec, 'label' | 'kind' | 'effect' | 'placeholder'>; snap: FormSnapshotLike; current: string; extra?: ReactNode }): ReactNode {
  const [text, setText] = useState(current)
  const latest = useRef(current)
  latest.current = current
  useEffect(() => { setText(current) }, [current])
  const writer = useFieldWrite(deps.write)
  const onBlur = (): void => {
    const next = fieldWriteOf(ns, path, field.kind === 'number' ? 'number' : 'text', text, current, snap.revision)
    if (next.kind === 'invalid') writer.show({ kind: 'invalid', text: next.text })
    else if (next.kind === 'write') void writer.run(next.write).then(o => { if (o.kind !== 'saved') setText(latest.current) })
  }
  return (
    <FieldRow id={id} label={field.label} effect={field.effect} status={writer.status}>
      <Input id={`orkest-settings-${id}`} data-settings-input={id} value={text} disabled={!snap.writable} spellCheck={false} placeholder={field.placeholder ?? '缺省'}
        inputMode={field.kind === 'number' ? 'numeric' : undefined} style={{ minWidth: 280 }}
        onChange={e => { setText(e.target.value) }} onBlur={onBlur} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      {extra}
    </FieldRow>
  )
}

function Group({ deps, group, served, runtime }: { deps: SectionDeps; group: GroupSpec; served: ReadonlySet<string>; runtime: RuntimeRows }): ReactNode {
  const snap = useForm(deps, group.ns)
  const runner = useForm(deps, RUNNER_NS)
  const runnerServed = served.has(RUNNER_NS)
  if (snap.status !== 'ready') return <section data-settings-group={group.ns} data-settings-group-state={snap.status} style={{ ...muted, padding: '12px 0' }}>{group.title}：{snap.status === 'loading' ? '正在读取…' : '没有在运行'}</section>
  return (
    <section data-settings-group={group.ns} style={{ paddingTop: 16 }}>
      <h4 style={{ margin: 0, color: T.label, fontSize: 15 }}>{group.title}</h4>
      {group.fields.map(f => {
        if (f.kind === 'elsewhere') return <p key={f.key} data-settings-elsewhere={`${group.ns}.${f.key}`} style={{ ...muted, margin: '8px 0 0' }}>{f.label}：{f.effect}</p>
        const own = fieldTextOf(snap.value, f.key)
        if (f.cliPath !== true || group.executorId === undefined) return <TextField key={f.key} deps={deps} id={`${group.ns}.${f.key}`} ns={group.ns} path={[f.key]} field={f} snap={snap} current={own} />
        const runnerPath = runnerPathOf(runner.value, group.executorId)
        const precedence = pathPrecedenceOf(runnerPath, own)
        return (
          <div key={f.key} data-settings-path={group.executorId} data-settings-precedence={precedence}>
            <TextField deps={deps} id={`${group.ns}.${f.key}`} ns={group.ns} path={[f.key]} field={f} snap={snap} current={own} />
            {runnerServed && runner.status === 'ready' && (
              <TextField deps={deps} id={`${RUNNER_NS}.cliPaths.${group.executorId}`} ns={RUNNER_NS} path={['cliPaths', group.executorId]} snap={runner} current={runnerPath}
                field={{ label: `${EXECUTORS_COPY.runnerPath}（${group.title}）`, kind: 'text', effect: '探测时优先于执行器自己的路径', placeholder: '未设' }} />
            )}
            <p data-settings-precedence-note="" style={{ ...muted, margin: '4px 0 0' }}>{EXECUTORS_COPY.precedence[precedence]}</p>
          </div>
        )
      })}
      {group.readonly.map(r => {
        const value = group.executorId === undefined ? undefined : readonlyValueOf(runtime, group.executorId, r.label)
        return (
          <div key={r.key} data-settings-readonly={`${group.ns}.${r.key}`} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '12px 0', borderBottom: `1px solid ${T.border}` }}>
            <span style={{ color: T.label, fontWeight: 500 }}>{r.label}</span>
            <code style={{ color: T.secondary, wordBreak: 'break-all' }}>{value ?? EXECUTORS_COPY.readonlyUnknown}</code>
            <span style={muted}>{EXECUTORS_COPY.readonlyNote}</span>
          </div>
        )
      })}
    </section>
  )
}

export function executorsSectionOf(deps: SectionDeps): (props: { close?: () => void }) => ReactNode {
  return function ExecutorsSection({ close }): ReactNode {
    const face = deps.forms.describe()
    const mirror = useSyncExternalStore(face.subscribe.bind(face), face.getSnapshot.bind(face))
    const served = new Set(mirror.view?.namespaces.map(n => n.ns) ?? [])
    const groups = servedGroupsOf(served)
    const runtime = useRuntimeRows(deps)
    const [missing, setMissing] = useState(false)
    const openPlugins = (): void => { if (!deps.openPluginBundle(EXECUTOR_ROWS_BUNDLE, close)) setMissing(true) }
    return (
      <div data-settings-executors="" style={{ display: 'flex', flexDirection: 'column', padding: '0 4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button size="sm" variant="outline" data-settings-open-plugins="" onClick={openPlugins}>{EXECUTORS_COPY.plugins}</Button>
          {missing && <span role="alert" style={{ color: T.error, fontSize: 12 }}>{EXECUTORS_COPY.pluginsMissing}</span>}
        </div>
        {groups.length === 0
          ? <div style={stateBox}>{EXECUTORS_COPY.empty}</div>
          : groups.map(g => <Group key={g.ns} deps={deps} group={g} served={served} runtime={runtime} />)}
      </div>
    )
  }
}

/** F013 T024：插件面板行详情里的单组（一个执行器 / 共享层 / 本机运行时的字段）；组不认识返回 null。 */
export function ExecutorGroupFor({ deps, ns }: { deps: SectionDeps; ns: string }): ReactNode {
  const face = deps.forms.describe()
  const mirror = useSyncExternalStore(face.subscribe.bind(face), face.getSnapshot.bind(face))
  const served = new Set(mirror.view?.namespaces.map(n => n.ns) ?? [])
  const runtime = useRuntimeRows(deps)
  const group = servedGroupsOf(new Set([ns]))[0]
  return group === undefined ? null : <Group deps={deps} group={group} served={served} runtime={runtime} />
}
