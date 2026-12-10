import { clientBundle } from '../../build/client-bundle.ts'

// 浏览器半边单独一份配置：要等 `tsdown`（宿主构建）生成 `lib/typert.remote-client.js` 之后再打包。
export default [clientBundle({ id: '@qiaozhi/orkest-core-service', entry: 'src/client/index.ts' })]
