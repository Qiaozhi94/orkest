// 分析器按 lib/types/X.d.ts ↔ src/X.ts 的约定找包入口；副本只有声明，这里原样 re-export。
export * from '../lib/types/index.js'
