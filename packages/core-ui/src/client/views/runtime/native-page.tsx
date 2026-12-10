/**
 * 「dsh 原生」tab（wireframes D3，与 CLI 类同一张 `.rt-card`）：协调载体与原生成员执行器在同一个 tab，两态（F041 FR-008 / UX-002，design §6）。
 * - **可用**（成员执行器已加载且在线）：状态「在线 · dsh <版本>」、接入方式「dsh ACP（私有 profile）」、组合可派工且计入可用组合、
 *   额度「按量计费」、能力位按探测、执行器说明（如跳过的 provider）、运行中与成员进程；底部保留「同时可作协调载体」说明。
 * - **不可用**：F014 FR-009 现状（恒在线的协调载体、组合标「仅协调」不计入、能力位按协调用途），另加一行「成员派工 · 不可用」写原因与处理办法。
 * @module @qiaozhi/orkest-core-ui/client/views/runtime/native-page
 */
import type { RuntimeNativeView, RuntimeView } from '@qiaozhi/orkest-core-service/types'

import type { CoordinatorApi, CoreApi } from '../../data/api.ts'
import { Inflight, Members } from './adapter-page.tsx'
import { CapabilityTable } from './capability-table.tsx'
import { ComboTable } from './combo-table.tsx'
import { NATIVE_CAPABILITIES, NATIVE_MEMBER_COPY, NATIVE_PAGE_COPY, defaultCarrierOf, nativePageOf } from './native-member-model.ts'
import type { NativePage as NativePageModel } from './native-member-model.ts'
import { Dot, Heading, Line, QuotaText } from './runtime-parts.tsx'
import { PAYG_QUOTA } from './runtime-basics.ts'

interface Props {
  view: Pick<RuntimeView, 'executors' | 'native'>
  api: CoreApi
  coordinator: CoordinatorApi | undefined
  checking: boolean
  onRecheck: () => void
  onOpenSettings: () => void
  onOpen: (roomId: string, dispatchId: string) => void
}

/** 卡头（两态共用）。 */
function Head({ checking, onRecheck }: Pick<Props, 'checking' | 'onRecheck'>) {
  return (
    <p className="rt-line rt-card-head">
      <strong>dsh</strong>
      <span className="rt-card-act"><button type="button" data-runtime-recheck="dsh-native" disabled={checking} onClick={onRecheck}>{checking ? '检查中…' : '重新检查'}</button></span>
    </p>
  )
}

/** 生效配置里的「默认协调载体」（两态都有：协调载体不依赖成员执行器）。 */
function Carrier({ native, onOpenSettings }: { native: RuntimeNativeView; rows: NativePageModel['rows']; onOpenSettings: () => void }) {
  // F041 T018 补：生效的缺省载体（Orkest 设置 → dsh 缺省模型）与来源，显示名走统一格式。
  const carrier = defaultCarrierOf(native)
  return (
    <Line label="默认协调载体">
      <span data-native-carrier-value="">{carrier?.label ?? '—'}</span>
      {carrier !== undefined && <span className="rt-meta" data-native-carrier-source={carrier.source}>（{carrier.sourceText}）</span>}
      <button type="button" onClick={onOpenSettings}>去配置 →</button>
    </Line>
  )
}

function Available({ page, props }: { page: Extract<NativePageModel, { state: 'available' }>; props: Props }) {
  const e = page.executor
  return (
    <div className="rt-card" data-adapter-page="dsh-native" data-adapter-kind="dsh" data-native-state="available">
      <Head checking={props.checking} onRecheck={props.onRecheck} />
      <Line label="状态"><span data-native-status=""><Dot kind={e.online ? 'online' : 'unknown'} />{page.statusText}</span></Line>
      {e.versionWarning !== undefined && <p data-version-warning="" className="rt-note warn">⚠ {e.versionWarning}</p>}
      <Line label="角色" data-native-role=""><span>{NATIVE_MEMBER_COPY.role}</span><small className="rt-why">ⓘ {NATIVE_MEMBER_COPY.roleNote}</small></Line>
      <Line label="接入方式"><span data-native-access="">{NATIVE_MEMBER_COPY.access}</span></Line>
      <Line label="模型与密钥"><span>{NATIVE_PAGE_COPY.models}</span><button type="button" onClick={props.onOpenSettings}>去配置 →</button></Line>
      <Line label="额度"><QuotaText quota={PAYG_QUOTA} /><small className="rt-why">ⓘ {NATIVE_MEMBER_COPY.quota}</small></Line>
      <details className="rt-detail" data-runtime-ratings=""><summary>推荐档次</summary>
      <Heading note={NATIVE_MEMBER_COPY.combosTitle}>执行组合</Heading>
      <ComboTable rows={page.rows} coordinator={props.coordinator} detail name="native" />
      {page.notes.map(n => <p key={n} data-native-note="" className="rt-note warn">⚠ {n}</p>)}
      <p className="rt-note">ⓘ {NATIVE_MEMBER_COPY.addModel}</p>
      </details>
      <details className="rt-detail" data-runtime-diagnostics=""><summary>诊断详情</summary>
      <Heading note="11 行 = 执行器能力位全集；全站置灰文案的唯一来源">能力位</Heading>
      <CapabilityTable executorId="dsh-native" table={page.capabilities} onRecheck={props.onRecheck} checking={props.checking} />
      <Heading note="只读">生效配置</Heading>
      {(e.effectiveConfig ?? []).map(c => <Line key={c.label} label={c.label} data-config-item={c.label}><span>{c.value}</span></Line>)}
      <Carrier native={props.view.native} rows={page.rows} onOpenSettings={props.onOpenSettings} />
      <p className="rt-note">ⓘ {NATIVE_PAGE_COPY.readonly}</p>
      <p data-native-carrier="" className="rt-note">ⓘ {NATIVE_MEMBER_COPY.carrier}</p>
      <Heading>运行中</Heading>
      <Inflight e={e} onOpen={props.onOpen} />
      <Members e={e} api={props.api} />
      </details>
    </div>
  )
}

function Unavailable({ page, props }: { page: Extract<NativePageModel, { state: 'unavailable' }>; props: Props }) {
  const native = props.view.native
  return (
    <div className="rt-card" data-adapter-page="dsh-native" data-adapter-kind="dsh" data-native-state="unavailable">
      <Head checking={props.checking} onRecheck={props.onRecheck} />
      <Line label="状态"><span><Dot kind="online" />{NATIVE_PAGE_COPY.state}</span></Line>
      <Line label={NATIVE_MEMBER_COPY.memberLabel} data-native-member-unavailable="">
        <span><Dot kind="unavailable" />{NATIVE_MEMBER_COPY.unavailable}：<span data-native-unavailable-why="">{page.reason}</span></span>
        <small className="rt-why" data-native-fix="">处理办法：{page.fix}</small>
      </Line>
      <Line label="角色" data-native-role=""><span>{NATIVE_PAGE_COPY.role}</span><small className="rt-why">ⓘ {NATIVE_PAGE_COPY.roleNote}</small></Line>
      <Line label="接入方式"><span>{NATIVE_PAGE_COPY.access}</span></Line>
      <Line label="模型与密钥"><span>{NATIVE_PAGE_COPY.models}</span><button type="button" onClick={props.onOpenSettings}>去配置 →</button></Line>
      <Line label="额度"><QuotaText quota={PAYG_QUOTA} /></Line>
      <details className="rt-detail" data-runtime-diagnostics=""><summary>诊断详情</summary>
      <Heading note={NATIVE_PAGE_COPY.combosTitle}>执行组合</Heading>
      {page.rows.length === 0
        ? <p data-runtime-empty="native" className="rt-note">{NATIVE_PAGE_COPY.none}</p>
        : <ComboTable rows={page.rows} coordinator={undefined} detail name="native" />}
      {native.unlisted.length > 0 && <p data-native-unlisted="" className="rt-note warn">⚠ 列不出模型的来源：{native.unlisted.join('、')}</p>}
      <p className="rt-note">ⓘ {NATIVE_PAGE_COPY.addModel}</p>
      <Heading note="11 行 = 执行器能力位全集；按协调用途写原因">能力位</Heading>
      <CapabilityTable executorId="dsh-native" table={NATIVE_CAPABILITIES} onRecheck={() => undefined} checking={false} />
      <Heading note="只读">生效配置</Heading>
      <Carrier native={native} rows={page.rows} onOpenSettings={props.onOpenSettings} />
      <p className="rt-note">ⓘ {NATIVE_PAGE_COPY.readonly}</p>
      <p className="rt-note">ⓘ {NATIVE_PAGE_COPY.carrier}</p>
      <p data-native-no-process="" className="rt-note">ⓘ {NATIVE_PAGE_COPY.noMembers}</p>
      </details>
    </div>
  )
}

/** @param props.onRecheck - wireframes D3 的「重新检查」：重读成员执行器探测与模型清单（走全部重新检查）。 */
export function NativePage(props: Props) {
  const page = nativePageOf(props.view)
  return page.state === 'available' ? <Available page={page} props={props} /> : <Unavailable page={page} props={props} />
}
