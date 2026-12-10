/**
 * F018 T026 的会话日志读取，F016 T012 起实现移到库包 `@qiaozhi/orkest-session-log-reader`（Core 与 Evidence 共用一份，
 * 避免两处各写一份解析而漂移）。此处只再导出，保持 core-service 内既有的导入路径不变。
 */
export { anchorTurnCalls } from '@qiaozhi/orkest-session-log-reader'
export type { AnchorTurnCalls, LoggedToolCall } from '@qiaozhi/orkest-session-log-reader'
