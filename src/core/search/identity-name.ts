/**
 * 搜索顶组「标签与页面」的候选集：从页/标签目录（`kb.pages()`/`kb.tags()`）按名字现算。
 *
 * 为什么不从 FTS 命中的前 50 行里筛：页/标签是模型里的**身份块**，不是索引进去的普通块；
 * 命中被 BM25 排在 50 名之外时，筛已经来不及。目录是现成的全局读面（工作集模式也全量同步），
 * 扫一遍比再跑一次 MATCH 便宜，也不受命中上限截断。
 *
 * 判据与 `@` 共用 `matchedNameOf` 的**严格档**（字面或拼音，不含模糊子序）：
 * 全库搜的是文档/FTS 口径，候选面专用的子序档会把长英文页名碰巧凑出查询词，
 * 排到真正正文命中之前（实测 LONGTARGET 凑中 "How I Learned ..."）。页/标签的描述
 * 里碰巧含查询词不算**顶组**名字命中，但经由正文/属性等来源命中时仍按
 * `identityFacetOf` 归入页/标签身份组，不被当成普通块排序。
 */
import { hasList, isDeleted, type Block } from '../model/model.ts'
import { walkForest } from '../model/walk.ts'
import { exactNameHit, matchedNameOf, type MatchedName } from './match-source.ts'
import { matchScore } from './pinyin-match.ts'

export interface IdentityNameHit {
  block: Block
  name: MatchedName
  /** 地址逐字命中（或全拼逐字）——与 `@` 的首档一致，排在同组其他名字前 */
  exact: boolean
  score: number
}

/**
 * 页/标签身份的唯一判据：只看露面 `_lists`，兼位按页（与顶组页先于标签同一口径）。
 * 有别名地址的普通块、实例记录、字段定义、查询视图都不是页/标签。
 */
export type IdentityFacet = 'page' | 'tag'

export function identityFacetOf(b: Block | undefined): IdentityFacet | null {
  if (!b) return null
  if (hasList(b, 'page')) return 'page'
  if (hasList(b, 'tag')) return 'tag'
  return null
}

/** 一块是不是页/标签身份（含兼位）；别的身份（字段定义、查询视图…）不进顶组 */
export function isIdentityBlock(b: Block): boolean {
  return identityFacetOf(b) !== null
}

/** 这一块作为页/标签的名字命中；不是身份或名字没命中 ⇒ `null` */
export function identityNameHitOf(b: Block | undefined, term: string): IdentityNameHit | null {
  if (!b || isDeleted(b) || !isIdentityBlock(b)) return null
  const name = matchedNameOf(b, term, { fuzzy: false })
  if (name === null) return null
  return {
    block: b,
    name,
    exact: exactNameHit(b, term),
    score: matchScore(name.text, term) ?? 0,
  }
}

/**
 * 全部页/标签的名字命中，按稳定顺序排好并截到 `limit`。
 *
 * 顺序：地址逐字 → 名字匹配分高 → 页在标签前 → 目录原序（页面文档序）。
 * 目录原序已包含页/标签的全局身份顺序；同分不再引入 id 排序这种用户不可解释的 tie-break。
 */
export function identityNameHits(
  blocks: readonly Block[],
  term: string,
  limit: number,
): IdentityNameHit[] {
  const n = Math.max(0, Math.trunc(limit))
  if (n === 0) return []
  const hits: IdentityNameHit[] = []
  const seen = new Set<string>()
  for (const b of blocks) {
    if (seen.has(b.id)) continue
    const hit = identityNameHitOf(b, term)
    if (!hit) continue
    seen.add(b.id)
    hits.push(hit)
  }
  const facetRank = (b: Block): number => (identityFacetOf(b) === 'page' ? 0 : 1)
  hits.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      b.score - a.score ||
      facetRank(a.block) - facetRank(b.block),
  )
  return hits.slice(0, n)
}

/** 森林里的页/标签（扫描降级／测试的兜底；工作集模式必须由装配层注入全局目录） */
export function identityBlocksOf(forest: readonly Block[]): Block[] {
  const out: Block[] = []
  walkForest(forest, (b) => {
    if (isIdentityBlock(b)) out.push(b)
  })
  return out
}
