/**
 * J3 的报文固件：不声明 `session/resume` 的 initialize 回执（其余同 opencode 1.18.32 实录），与 load 回执的 configOptions。
 */
import { INIT_RESULT, configOptions } from '../../../packages/executor-acp/tests/support/fake-agent.ts'

export const INIT = {
  withoutResume: { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, sessionCapabilities: { close: {}, fork: {}, list: {} } } },
  configOptions: configOptions(),
}
