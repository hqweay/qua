/**
 * 兄弟序 key 的**纯生成**：只回答「给 n 个同层块，生成 n 个严格递增的 `ord`」。
 *
 * 为什么单独一个零依赖叶子：这个算法也要在主进程的 v18→v19 迁移里跑（把 `left` 链
 * 折成 `ord`），而主进程的准入白名单只许零依赖的 core 叶子。它**不认识块**——没有
 * 树、没有 parent、没有渲染，只有字符串；块语义仍留在 `core/model/order.ts`。
 */
import { generateNKeysBetween } from 'fractional-indexing'

export function ordKeysForSiblings(n: number): string[] {
  return n > 0 ? generateNKeysBetween(null, null, n) : []
}
