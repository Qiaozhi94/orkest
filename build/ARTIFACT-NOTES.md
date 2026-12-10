# dsh client artifact conventions (F001, T006)

Recorded by comparing real published artifacts under
`~/.dsh/profiles/node_modules/@deepseek-ai/*/lib/client.js` (version
`0.1.6-alpha.1`) against the source config in the read-only mirror
`deepseek-harness/packages/client/tsdown.client.ts`.

Samples (three sizes, plus one platform module for contrast):

| Package | `lib/client.js` size | Notes |
|---|---|---|
| `@deepseek-ai/dsh-client-ui-brand-official` | 1863 B | tiny, no CSS |
| `@deepseek-ai/dsh-client-ui-sidebar` | 22519 B | one CSS Module |
| `@deepseek-ai/dsh-client-ui-attachment` | 46007 B | six CSS Modules |
| `@deepseek-ai/dsh-api-gateway` | 74281 B | large, only `cordis` external |

## 1. Outer wrapper

The whole artifact is exactly one call; `id` is the package name and the
factory closes over the injected `require` (no import map, no globals):

```js
window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-client-ui-brand-official",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		...
		return module.exports;
	}
});
```

Observed in all four samples: `load(` count = 1, `Symbol.toStringTag`
prologue = 1, tab-indented pretty output (not minified), trailing blank line
then `//# sourceMappingURL=client.js.map`.

This is produced by the source config (`tsdown.client.ts:577-579`):

- `banner`: `window.__ModuleLoader__.load({ id: "<name>", factory: (require) => {`
- `intro`: `var module = { exports: {} }; var exports = module.exports;`
- `footer`: `return module.exports; } });`

Output shape: `format: 'cjs'`, `platform: 'browser'`, `outDir: 'lib'`,
`outputOptions.entryFileNames: 'client.js'`, `clean: false`, `dts: false`.

## 2. External dependency set

`require("<specifier>")` calls found in each sample (tree-shaken, so this is
the used subset of the allowed set, not the allowed set itself):

| Package | `require()` specifiers observed |
|---|---|
| brand-official | `react/jsx-runtime`, `@deepseek-ai/dsh-client-ui-primitives` |
| attachment | `react`, `react-dom`, `react/jsx-runtime`, `@deepseek-ai/dsh-client-ui-primitives` |
| sidebar | `react`, `react/jsx-runtime`, `@deepseek-ai/dsh-client-store`, `@deepseek-ai/dsh-client-ui-primitives`, `@deepseek-ai/dsh-client-ui-slots` |
| api-gateway | `@deepseek-ai/cordis` |

The allowed set is `PLATFORM_MODULES ∪ PRELOADED_CLIENT_EXTERNALS ∪
dsh.client.external` (`tsdown.client.ts:413-423`); everything else is inlined.
`PLATFORM_MODULES` (`client/web/src/platform.ts`):

```
react, react/jsx-runtime, react-dom, react-dom/client, @deepseek-ai/cordis,
@deepseek-ai/dsh-client-store, @deepseek-ai/dsh-client-ui-slots,
@deepseek-ai/dsh-client-ui-primitives, @deepseek-ai/dsh-client-ui-dockkit
```

`PRELOADED_CLIENT_EXTERNALS` is empty in `0.1.6-alpha.1`. Subpath requests are
allowed via `dsh.client.external` (e.g. `dsh-api-session-controller` requires
`@deepseek-ai/dsh-api-gateway/client`). Inlined non-shared deps are visible as
`//#region ...node_modules/.pnpm/clsx@.../dist/clsx.mjs` (sidebar) — ordinary
libraries and `@deepseek-ai/cosmokit` / `@deepseek-ai/schemastery` inline.

Purity gate (`dsh-client-bundle-purity`, `tsdown.client.ts:490-508`): any
`@deepseek-ai/*` value import that is not requested as an external, not an
inline-safe wire layer (`INLINE_SAFE`), not a vendored lib, and not a generated
`/remote` contribution fails the build. Type-only imports never reach it.

## 3. Style injection

CSS Modules are inlined as virtual modules. Each injects one `<style>` at
factory execution, guarded by `data-plugin-css`, and exports the hashed class
map (sidebar `client.js:20-44`):

```js
const css = ".hHd-Xa_root{...}";
const tagId = "@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css";
if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
	const tag = document.createElement("style");
	tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-sidebar";
	tag.dataset.pluginCss = tagId;
	tag.textContent = css;
	document.head.appendChild(tag);
}
var SidebarRoot_module_css_default = { "brand": "hHd-Xa_brand", ... };
```

`?inline` CSS instead exports compiled text (`dsh-css-text-inline`); plain
`.css` gets the same injector with no class map (`dsh-css-global-inline`).
Class hashing uses lightningcss pattern `[hash]_[local]` and the CSS is
minified. Counts: brand-official 0 style tags, sidebar 1, attachment 6.

## 4. Source map

Every sample ends with `//# sourceMappingURL=client.js.map`, but **no
`lib/client.js.map` is published** — the `files` list only ships
`lib/index.js`, `lib/client.js`, `lib/types/**/*.d.ts`. So the comment is a
build-time guarantee, not a shipped asset; consumers see a 404 for the map.

Source config sets `sourcemap: true` and chains tsc's `lib/types` maps
(`dsh-tsc-sourcemap`). Our build emits `lib/client.js.map` next to the
artifact (richer than upstream's published set); it does not alter the JS.

## 5. Tradeoffs in Orkest's `build/client-bundle.ts`

- Bundler: `tsdown` (same family as dsh: tsdown → rolldown + oxc), pinned
  `^0.22.2` to match the mirror's root `devDependencies`. We build directly
  from `src/client/index.ts` instead of `lib/types/client/index.js`, because
  Orkest has no separate tsc `lib/types` pass; no source-map chaining is
  needed for the static-assertion phase.
- CSS Modules / `?inline` inlining is **not yet implemented** in the shared
  config (T006 records the convention; T008 only requires wrapper + external
  set). A future package that imports CSS must add the lightningcss virtual
  loaders before it can build.
- We emit the `.map` alongside the JS (upstream builds it but does not publish
  it), so T009's negative case and future debugging have a real map on disk.
- `PLATFORM_MODULES` is a checked-in snapshot (`build/platform-modules.json`).
  Drift detection reads the frozen module table out of the published
  `@deepseek-ai/dsh-web-frontend` dist bundle (pinned `0.1.6-alpha.1` root
  devDependency — the published package does not ship `src/platform.ts`, only
  its exported type). `DSH_MIRROR=<checkout>` additionally cross-checks the
  read-only source mirror. Snapshot/dsh disagreement fails the test.
- dsh's `clientBuildEnvironmentDefines` (`DSH_CLIENT_*`) is not replicated: our
  routes do not read those values, so the config only defines
  `process.env.NODE_ENV` and `import.meta.env` / `.MODE` (production).
- The TypeScript language server is not installed in this environment, so
  `tsc --noEmit` (root `tsconfig.json`, wired into `npm run verify`) is the
  type gate instead of `lsp_diagnostics`.
- Known gap (Phase A2): the build emits only the browser half (`lib/client.js`).
  The host half `src/index.ts` and `exports["."]` (`lib/index.js`) are declared
  but not yet compiled; T010-T014 own the node-half build and the UI.
