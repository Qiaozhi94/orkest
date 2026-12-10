/** Test-owned platform/preload input; the shipped dsh service, adapters and Registry remain real. */
import type { Page } from 'playwright'

export type Profile = `${'web' | 'desktop'}:${'windows' | 'macos' | 'linux'}`
export const PROFILES: readonly Profile[] = ['web:windows', 'web:macos', 'web:linux', 'desktop:windows', 'desktop:macos', 'desktop:linux']
export interface ShortcutProbe {
  service: {
    runtime: string
    platform: string
    register(command: unknown): () => void
    catalog: { subscribe(listener: () => void): () => void; getSnapshot(): readonly { id: string; binding: unknown; keys: string[]; issue: unknown; conflicts: string[]; aria?: string }[] }
    fixedCatalog: { getSnapshot(): readonly { id: string; bindings: unknown }[] }
    config: { subscribe(listener: () => void): () => void; getSnapshot(): { document: unknown; revision: string; status: string } }
    describeBinding(binding: unknown): { issue: unknown; conflicts: string[] }
    edit(edit: unknown, revision: string): Promise<{ status: string }>
  }
  selectPanel(id: string | null): void
  runs: Record<string, number>
  emit(code: string, repeat?: boolean, stale?: boolean, modifiers?: string[]): void
  publish(overrides: Record<string, unknown>): void
  writes: number
  subscriptions: number
}

export async function observePlatform(page: Page, profile: Profile, seed = false): Promise<void> {
  await page.addInitScript(({ profile, seed }) => {
    const [runtime, platform] = profile.split(':')
    Object.defineProperty(navigator, 'platform', { configurable: true, value: platform === 'macos' ? 'MacIntel' : platform === 'windows' ? 'Win32' : 'Linux x86_64' })
    const observation = { runs: {} as Record<string, number>, writes: 0, subscriptions: 0 } as ShortcutProbe
    Reflect.set(globalThis, '__orkestPlatformProbe', observation)
    const initialDocument: { schemaVersion: number; profiles: Record<string, Record<string, unknown>> } = { schemaVersion: 2, profiles: seed ? { [profile]: { 'session.new': { code: 'KeyN', modifiers: ['primary', 'alt', 'shift'] }, 'dormant.command': null } } : {} }
    if (runtime === 'web') {
      if (seed) localStorage.setItem('dsh.keybindings.v1', JSON.stringify(initialDocument))
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) { if (key === 'dsh.keybindings.v1') observation.writes++; write.call(this, key, value) }
    }
    if (runtime === 'desktop') {
      const mark = (): void => { document.documentElement.dataset.platform = platform === 'macos' ? 'darwin' : platform === 'windows' ? 'win32' : 'linux' }
      if (document.documentElement) mark()
      else new MutationObserver((_records, observer) => { if (document.documentElement) { mark(); observer.disconnect() } }).observe(document, { childList: true })
      const inputs = new Set<(input: unknown) => void>()
      const updates = new Set<(snapshot: unknown) => void>()
      let sequence = 1
      let snapshot = { revision: 'fixture-1', sequence, status: 'ready', error: null, usingDefaults: !seed, document: initialDocument }
      observation.emit = (code, repeat = false, stale = false, modifiers = [platform === 'macos' ? 'meta' : 'control', 'shift']) => {
        const input = { kind: 'keyboard', frameName: '', revision: stale ? 'stale' : snapshot.revision,
          code, control: modifiers.includes('control'), meta: modifiers.includes('meta'), alt: modifiers.includes('alt'), shift: modifiers.includes('shift'), repeat }
        for (const listener of inputs) listener(input)
      }
      observation.publish = overrides => {
        sequence++
        snapshot = { ...snapshot, sequence, revision: `fixture-${sequence}`, usingDefaults: false,
          document: { schemaVersion: 2, profiles: { [profile]: overrides } } }
        for (const listener of updates) listener(snapshot)
      }
      Reflect.set(globalThis, 'dshDesktop', {
        protocolVersion: 1,
        keyboard: { subscribe(listener: (input: unknown) => void) { inputs.add(listener); return () => { inputs.delete(listener) } }, closeWindow: async () => {} },
        shortcuts: { get: async () => snapshot, edit: async () => { observation.writes++; throw new Error('Unexpected preference write') },
          subscribe(listener: (snapshot: unknown) => void) { updates.add(listener); return () => { updates.delete(listener) } }, recording: async () => {} },
      })
    }
    Object.defineProperty(globalThis, '__ModuleLoader__', {
      configurable: true,
      set(target: { load(registration: { id: string; chunk?: unknown; factory(require: unknown): Record<string, unknown> }): void }) {
        Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, writable: true, value: target })
        let load = target.load.bind(target)
        const observeLoad: typeof target.load = registration => {
          if (!['@deepseek-ai/dsh-client-ui-workspace', '@qiaozhi/orkest-core-ui'].includes(registration.id) || registration.chunk !== undefined) { load(registration); return }
          load({ ...registration, factory(require) {
            const exports = registration.factory(require)
            const apply = exports.apply as (ctx: { shortcuts: ShortcutProbe['service']; layout: { selectPanel(id: string | null): void } }) => unknown
            return { ...exports, apply(ctx: Parameters<typeof apply>[0]) {
              if (registration.id === '@deepseek-ai/dsh-client-ui-workspace') { observation.service = ctx.shortcuts; observation.selectPanel = id => { ctx.layout.selectPanel(id) } }
              const wrap = (shortcuts: ShortcutProbe['service']): ShortcutProbe['service'] => new Proxy(shortcuts, { get(service, property) {
                if (registration.id === '@qiaozhi/orkest-core-ui' && (property === 'catalog' || property === 'config')) {
                  const store = Reflect.get(service, property, service) as { subscribe(listener: () => void): () => void }
                  return new Proxy(store, { get(value, key) {
                    if (key !== 'subscribe') return Reflect.get(value, key, value)
                    return (listener: () => void) => { observation.subscriptions++; const off = store.subscribe(listener); let live = true; return () => { if (live) { live = false; observation.subscriptions--; off() } } }
                  } })
                }
                if (property !== 'register') return Reflect.get(service, property, service)
                return (command: { id: string; resolve(...args: unknown[]): { status: string; run?: () => void } }) => shortcuts.register({ ...command, resolve(...args: unknown[]) {
                  const resolution = command.resolve(...args)
                  if (resolution.status !== 'handled' || resolution.run === undefined) return resolution
                  return { ...resolution, run: () => { observation.runs[command.id] = (observation.runs[command.id] ?? 0) + 1; resolution.run?.() } }
                } })
              } })
              return apply.call(exports, new Proxy(ctx, { get(context, property) {
                if (property === 'shortcuts') return wrap(ctx.shortcuts)
                if (property === 'inject') return (deps: string[], fn: (scope: unknown) => unknown) => {
                  const inject = Reflect.get(context, property, context) as (deps: string[], fn: (scope: unknown) => unknown) => unknown
                  return inject.call(context, deps, deps.includes('shortcuts') ? (scope: unknown) => fn(new Proxy(scope as { shortcuts: ShortcutProbe['service'] }, { get(value, key) { return key === 'shortcuts' ? wrap(value.shortcuts) : Reflect.get(value, key, value) } })) : fn)
                }
                return Reflect.get(context, property, context)
              } }))
            } }
          } })
        }
        Object.defineProperty(target, 'load', { configurable: true, get: () => observeLoad, set(next: typeof target.load) { load = next.bind(target) } })
      },
    })
  }, { profile, seed })
}

export async function pressCandidate(page: Page, profile: Profile, code: 'Comma' | 'Period', repeat = false): Promise<void> {
  if (profile === 'desktop:windows' || profile === 'desktop:macos') {
    await page.evaluate(({ code, repeat }) => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).emit(code, repeat) }, { code, repeat })
  } else {
    await page.keyboard.press(`${profile.endsWith('macos') ? 'Meta' : 'Control'}+Shift+${code === 'Comma' ? ',' : '.'}`)
  }
}

/** Drive the current catalog binding, including user changes; native input never synthesizes a DOM keydown. */
export async function pressCommand(page: Page, profile: Profile, id: string, repeat = false): Promise<void> {
  const binding = await page.evaluate(id => {
    const service = (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).service
    return service.catalog.getSnapshot().find(row => row.id === id)?.binding as { code: string; modifiers: string[] } | null
  }, id)
  if (binding === null || binding === undefined) throw new Error(`Unbound command: ${id}`)
  if (profile === 'desktop:windows' || profile === 'desktop:macos') {
    await page.evaluate(({ binding, repeat }) => { (Reflect.get(globalThis, '__orkestPlatformProbe') as ShortcutProbe).emit(binding.code, repeat, false, binding.modifiers) }, { binding, repeat })
  } else {
    const key = binding.code === 'Comma' ? ',' : binding.code === 'Period' ? '.' : binding.code.startsWith('Key') ? binding.code.slice(3).toLowerCase() : binding.code === 'Slash' ? '/' : binding.code
    const names: Record<string, string> = { control: 'Control', meta: 'Meta', alt: 'Alt', shift: 'Shift' }
    const modifiers = binding.modifiers.map(mod => names[mod]).join('+')
    await page.keyboard.press(`${modifiers}+${key}`)
  }
}

/** Native platform markers alter Desktop chrome geometry; activate the rail through its real keyboard control. */
export async function openPlatform(env: import('./orkest.ts').Env, profile: Profile, seed = false): Promise<Page> {
  const page = await env.browser.newPage({ viewport: { width: 1400, height: 900 } })
  await observePlatform(page, profile, seed)
  await page.goto(env.dsh.url)
  await page.locator('[data-rail-item="task"]').focus({ timeout: 30000 })
  await page.keyboard.press('Enter')
  await page.locator('[data-orkest-workbench]').waitFor()
  await page.waitForFunction(() => document.querySelector('[data-core-state="connecting"]') === null)
  return page
}
