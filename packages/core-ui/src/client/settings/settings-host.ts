/**
 * F013（design §2 / §6）—— Orkest 设置页对 dsh 设置设施的最小面。实现在 contracts（`settings-write.ts`），notify 的「通知」页共用；
 * 这里只转出，设置页各模块照旧从本文件取。
 * @module @qiaozhi/orkest-core-ui/client/settings/settings-host
 */
export { writeDepsOf } from '@qiaozhi/orkest-contracts'
export type { ConfigFormsLike, DescribeFaceLike, FormLike, FormSnapshotLike, SettingsWriteDeps } from '@qiaozhi/orkest-contracts'
