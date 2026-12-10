import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin identity for the Orkest core UI row. */
export const name = '@qiaozhi/orkest-core-ui'

/**
 * Host half of the Orkest core UI row.
 *
 * Its only job is the activation marker: exactly one log line when the row is
 * loaded, which the real-environment pass (T022) greps out of the dsh startup
 * log to prove the pack was installed and the row mounted.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx: Context): void {
  // Two markers on purpose: dsh web composes no console logger exporter, so
  // ctx.logger.info only lands in cordis's in-memory ring buffer (and is not
  // flushed on shutdown). Stay on the idiomatic logger path for when an
  // exporter is composed, and also write to stdout so T013/T022's startup-log
  // grep is verifiable today.
  ctx.logger.info('[orkest] core-ui row activated')
  process.stdout.write('[orkest] core-ui row activated\n')
}
