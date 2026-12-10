/**
 * BUG-20261109002 —— dsh 宿主目录选择 Remote（`remote.directoryPicker`）在浏览器侧的类型化门面：新建项目对话框浏览目录用。
 * @module @qiaozhi/orkest-core-ui/client/data/directory-picker-api
 */
import { RemoteCallError, unwrap } from './api.ts'

/** dsh 目录选择的一项（与 `@deepseek-ai/dsh-host-directory-picker` 的 `DirectoryEntry` 同形）。 */
export interface DirectoryEntry { readonly name: string; readonly path: string; readonly hidden: boolean }
/** 一层目录的列举结果（同 dsh `DirectoryListing`）。 */
export interface DirectoryListing {
  readonly path: string
  readonly home: string
  readonly crumbs: readonly DirectoryEntry[]
  readonly entries: readonly DirectoryEntry[]
  readonly truncated: boolean
}

/**
 * BUG-20261109002：dsh 宿主的目录选择（`remote.directoryPicker`）。宿主启动时二选一：browse 形态提供 `list` / `createDirectory`，
 * native 形态只提供 `pick`（另一组以 `directory-picker/unavailable` 拒绝）。失败一律抛 {@link RemoteCallError}，`detail` 带 `code`。
 */
export interface DirectoryPickerApi {
  list(path?: string, signal?: AbortSignal): Promise<DirectoryListing>
  createDirectory(path: string, name: string): Promise<string>
  pick(): Promise<string | null>
}

type PositionalRemote = Record<string, (...args: never[]) => Promise<unknown>>

export function directoryPickerApiOf(ns: PositionalRemote): DirectoryPickerApi {
  const call = async <T>(name: string, ...args: unknown[]): Promise<T> => {
    const fn = ns[name] as ((...a: unknown[]) => Promise<unknown>) | undefined
    if (fn === undefined) throw new RemoteCallError(`directoryPicker.${name}`, { code: 'directory-picker/unavailable', message: `宿主没有 directoryPicker.${name}` })
    return unwrap<T>(`directoryPicker.${name}`, await fn.apply(ns, args))
  }
  return {
    list: (path, signal) => call('list', path, signal),
    createDirectory: (path, name) => call('createDirectory', path, name),
    pick: () => call('pick'),
  }
}
