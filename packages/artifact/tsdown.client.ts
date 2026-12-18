import { readFileSync } from 'node:fs'
import { clientBundle } from '../../build/client-bundle.ts'

// 浏览器半边单独一份配置：要等 `tsdown`（宿主构建）生成 `lib/typert.remote-client.js` 之后再打包。
const client = clientBundle({ id: '@qiaozhi/orkest-artifact', entry: 'src/client/index.ts' })
client.define = {
  ...client.define,
  __ORKEST_OUTPUTS_CSS__: JSON.stringify(readFileSync(new URL('./src/client/outputs.css', import.meta.url), 'utf8')),
}
export default [client]
