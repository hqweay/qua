/**
 * `#` / `##` 检索排序与成员资格判据（纯函数，零 DOM）。
 *
 * 三组（标签 > 页面 > 实例）与 `Shift+Enter` 成员二级共用同一份：
 *   · 候选资格：标签成员栏（`memberSpecOf`）不排除带 `page` 露面或别名的记录，
 *     这里也只排除非记录身份（标签／日记／字段定义／查询／自动化）；
 *   · 组内排名：完整名称精确 > 前缀 > 子串 > 拼音 > 子序；同档依次看
 *     来源（自身名先于所属标签）、匹配位置、既有 `matchScore`、主名优先、
 *     已有使用记录（`recentIds`）、最近修改（实例）与稳定键/原序；
 *   · 独立封顶：每组单独截断并汇总 `{ shown, total }`，防止单组淹没其他组。
 */
import {
  aliasLeaf,
  aliasesOf,
  hasList,
  isAutomationBlock,
  isJournalBlock,
  isPropDefBlock,
  isQueryBlock,
  normalizeAlias,
  primaryAliasOf,
  type Block,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import {
  fullNamePinyinEquals,
  fuzzyNameTermsMatch,
  matchScore,
  nameTermsMatch,
} from '../../core/search/pinyin-match.ts'
import { scanTerms } from '../../core/search/query.ts'

/** 每组默认上限：标签／页面／实例各自独立封顶，互不淹没 */
export const HASH_GROUP_CAP = 20

/** 能否作为标签成员／实例候选：只排除非记录身份（含 `page` 露面的数据库成员允许入选） */
export function isInstanceMemberCandidate(b: Block): boolean {
  return (
    !hasList(b, 'tag') &&
    !isJournalBlock(b) &&
    !isPropDefBlock(b) &&
    !isQueryBlock(b) &&
    !isAutomationBlock(b)
  )
}

/** 命中档位：数值越小越靠前 */
export const HashMatchTier = {
  Exact: 0,
  Prefix: 1,
  Substring: 2,
  Pinyin: 3,
  Fuzzy: 4,
} as const
export type HashMatchTier = (typeof HashMatchTier)[keyof typeof HashMatchTier]

export interface HashMatchRank {
  tier: HashMatchTier
  /** 档内细化：字面精确(0) < 拼音全称精确(1)；叶子前缀(0) < 路径前缀(1) */
  sub: number
  /** 来源：0 = 自身名称/别名/可读标题，1 = 所属标签命中 */
  sourceRank: 0 | 1
  /** 首个匹配位置（越小越靠前） */
  pos: number
  /** 现有 `matchScore`（越大越靠前） */
  score: number
  /** 主名命中(0) < 副别名/正文兜底(1) */
  isPrimary: 0 | 1
  /** 展示用文本（叶子命中取叶子，否则全名） */
  text: string
  /** 是否为主名命中（false 时需在行上自证别名或带 anchor） */
  isPrimaryName: boolean
}

export interface HashSortKey {
  rank: HashMatchRank
  recentRank: number
  modified: number
  stableKey: string
  index: number
}

function compareCoreRank(a: HashMatchRank, b: HashMatchRank): number {
  return (
    a.sourceRank - b.sourceRank ||
    a.tier - b.tier ||
    a.sub - b.sub ||
    a.pos - b.pos ||
    b.score - a.score ||
    a.isPrimary - b.isPrimary ||
    a.text.length - b.text.length
  )
}

/**
 * 组内完整排序比较器。
 * 顺序：来源（实例自身 > 仅所属标签）→ 档位（精确 > 前缀 > 子串 > 拼音 > 子序）
 * → 档内子级 → 匹配位置 → matchScore → 主名优先 → recentIds → modified desc → 稳定键 → 原序。
 */
export function compareHashRanks(a: HashSortKey, b: HashSortKey): number {
  return (
    compareCoreRank(a.rank, b.rank) ||
    a.recentRank - b.recentRank ||
    b.modified - a.modified ||
    a.stableKey.localeCompare(b.stableKey) ||
    a.index - b.index
  )
}

/** 计算单个候选串对查询词的匹配等级；不命中返回 `null` */
export function scoreNameMatch(
  candidate: string,
  rawQuery: string,
  opts: { isPrimary?: boolean; sourceRank?: 0 | 1; checkLeaf?: boolean } = {},
): HashMatchRank | null {
  const trimmed = candidate.trim()
  const raw = rawQuery.trim()
  const terms = scanTerms(raw)
  if (trimmed === '' || terms.length === 0) return null

  const want = normalizeAlias(raw)
  const fullNorm = normalizeAlias(trimmed)
  const leafRaw = opts.checkLeaf ? aliasLeaf(trimmed) : trimmed
  const leafNorm = normalizeAlias(leafRaw)
  const isPrimary = opts.isPrimary === true
  const sourceRank = opts.sourceRank ?? 0
  const base = (
    tier: HashMatchTier,
    sub: number,
    pos: number,
    text: string,
  ): HashMatchRank => ({
    tier,
    sub,
    sourceRank,
    pos,
    score: matchScore(text, raw) ?? 0,
    isPrimary: isPrimary ? 0 : 1,
    text,
    isPrimaryName: isPrimary,
  })

  if (want !== '') {
    if (leafNorm === want) return base(HashMatchTier.Exact, 0, 0, leafRaw)
    if (fullNorm === want) return base(HashMatchTier.Exact, 0, 0, trimmed)
  }
  if (fullNamePinyinEquals(leafRaw, raw)) return base(HashMatchTier.Exact, 1, 0, leafRaw)
  if (leafRaw !== trimmed && fullNamePinyinEquals(trimmed, raw)) {
    return base(HashMatchTier.Exact, 1, 0, trimmed)
  }

  if (want !== '') {
    if (leafNorm.startsWith(want)) return base(HashMatchTier.Prefix, 0, 0, leafRaw)
    if (fullNorm.startsWith(want)) return base(HashMatchTier.Prefix, 1, 0, trimmed)
  }

  const leafLow = leafRaw.toLowerCase()
  const fullLow = trimmed.toLowerCase()
  if (terms.every((term) => leafLow.includes(term))) {
    const pos = Math.min(...terms.map((term) => leafLow.indexOf(term)))
    return base(pos === 0 ? HashMatchTier.Prefix : HashMatchTier.Substring, 0, pos, leafRaw)
  }
  if (terms.every((term) => fullLow.includes(term))) {
    const pos = Math.min(...terms.map((term) => fullLow.indexOf(term)))
    return base(pos === 0 ? HashMatchTier.Prefix : HashMatchTier.Substring, 1, pos, trimmed)
  }

  if (nameTermsMatch(leafRaw, raw)) return base(HashMatchTier.Pinyin, 0, Number.MAX_SAFE_INTEGER, leafRaw)
  if (leafRaw !== trimmed && nameTermsMatch(trimmed, raw)) {
    return base(HashMatchTier.Pinyin, 1, Number.MAX_SAFE_INTEGER, trimmed)
  }

  if (fuzzyNameTermsMatch(leafRaw, raw)) return base(HashMatchTier.Fuzzy, 0, Number.MAX_SAFE_INTEGER, leafRaw)
  if (leafRaw !== trimmed && fuzzyNameTermsMatch(trimmed, raw)) {
    return base(HashMatchTier.Fuzzy, 1, Number.MAX_SAFE_INTEGER, trimmed)
  }

  return null
}

/**
 * 评估一个块的全部名字来源（主别名、副别名、以及可选的可读标题投影 `extraText`），
 * 返回单一最优命中，避免同一块因多个别名而重复出现在结果里。
 */
export function bestBlockNameMatch(
  b: Block,
  rawQuery: string,
  opts: { extraText?: string; sourceRank?: 0 | 1 } = {},
): HashMatchRank | null {
  const aliases = aliasesOf(b)
  const primary = primaryAliasOf(b)
  let best: HashMatchRank | null = null
  const consider = (next: HashMatchRank | null): void => {
    if (!next) return
    if (!best || compareCoreRank(next, best) < 0) best = next
  }
  for (const a of aliases) {
    consider(
      scoreNameMatch(a, rawQuery, {
        isPrimary: a === primary,
        sourceRank: opts.sourceRank,
        checkLeaf: true,
      }),
    )
  }
  if (opts.extraText && opts.extraText.trim() !== '') {
    consider(
      scoreNameMatch(opts.extraText, rawQuery, {
        isPrimary: aliases.length === 0,
        sourceRank: opts.sourceRank,
        checkLeaf: false,
      }),
    )
  }
  return best
}

/** 构建 `recentIds` → 名次映射（越近越小） */
export function recentRankMap(recentIds: readonly string[]): Map<string, number> {
  return new Map(recentIds.map((id, i) => [id, i]))
}

/** 截断/未穷尽提示文案：未穷尽时不冒充精确总量，完整且截断时沿用既有 `ui.filter.resultCount` */
export function resultCountFooter(
  stats: { shown: number; total: number; complete?: boolean } | undefined,
): string | undefined {
  if (!stats) return undefined
  if (stats.complete === false) {
    return t('ui.retrieval.partialCount', { shown: stats.shown, total: stats.total })
  }
  if (stats.total <= stats.shown) return undefined
  return t('ui.filter.resultCount', { shown: stats.shown, total: stats.total })
}

/** 字符串列表按标准化值去重，保持首次出现顺序 */
export function dedupeByNorm(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of names) {
    const k = normalizeAlias(name) || name.trim().toLowerCase()
    if (k === '' || seen.has(k)) continue
    seen.add(k)
    out.push(name)
  }
  return out
}
