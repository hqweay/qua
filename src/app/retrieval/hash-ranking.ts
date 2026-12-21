/**
 * `#` / `##` 检索排序与成员资格判据（纯函数，零 DOM）。
 *
 * `#`（标签 > 页面，相关度优先、同等相关度标签优先）与 `##` 成员检索共用同一份：
 *   · 候选资格：标签成员栏（`memberSpecOf`）不排除带 `page` 露面或别名的记录，
 *     这里也只排除非记录身份（日记／字段定义／查询／自动化）；
 *   · 组内排名：完整名称精确 > 前缀 > 子串 > 拼音 > 子序；同档依次看
 *     来源（自身名先于所属标签）、匹配位置、既有 `matchScore`、主名优先、
 *     已有使用记录（`recentIds`）、最近修改（成员）与稳定键/原序；
 *   · 独立封顶：标签/页面各自截断并汇总 `{ shown, total }`，防止单组淹没其他组。
 */
import {
  BELONGS_TO_PROP,
  aliasLeaf,
  aliasesOf,
  blockLabel,
  displayNameOf,
  isAutomationBlock,
  isJournalBlock,
  isPropDefBlock,
  isQueryBlock,
  normalizeAlias,
  primaryAliasOf,
  prop,
  tagIdsOf,
  type Block,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import {
  fullNamePinyinEquals,
  fuzzyNameTermsMatch,
  matchScore,
  nameTermsMatch,
  sourcesTermsMatch,
  termMatchesText,
} from '../../core/search/pinyin-match.ts'
import { searchSourcesOf } from '../../core/search/document.ts'
import type { FtsSource } from '../../core/search/sources.ts'
import { scanTerms } from '../../core/search/query.ts'

/** 每组默认上限：标签／页面／实例各自独立封顶，互不淹没 */
export const HASH_GROUP_CAP = 20

/** 能否作为标签成员候选：只排除非记录身份（标签／页面也允许作为成员，按实际成员关系判定） */
export function isInstanceMemberCandidate(b: Block): boolean {
  return (
    !isJournalBlock(b) &&
    !isPropDefBlock(b) &&
    !isQueryBlock(b) &&
    !isAutomationBlock(b)
  )
}

/** 实际成员关系：直接带 `_tags` 或 `_belongsTo` 指向存活标签块（去重、仅有效标签） */
export function membershipTagIdsOf(b: Block, tagById: ReadonlyMap<string, Block>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (id: string): void => {
    if (tagById.has(id) && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const id of tagIdsOf(b)) push(id)
  const raw = prop<unknown>(b, BELONGS_TO_PROP)
  if (Array.isArray(raw)) {
    for (const id of raw) if (typeof id === 'string') push(id)
  }
  return out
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
  /** 字段相关性（0＝名称，数值越小越靠前；字段命中时 >0） */
  fieldRank?: number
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

export function compareCoreRank(a: HashMatchRank, b: HashMatchRank): number {
  return (
    a.sourceRank - b.sourceRank ||
    a.tier - b.tier ||
    a.sub - b.sub ||
    (a.fieldRank ?? 0) - (b.fieldRank ?? 0) ||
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

const FIELD_PRIORITY: Record<FtsSource, number> = {
  alias: 0,
  tag: 1,
  prop: 2,
  content: 3,
  link: 4,
  anchor: 5,
  ocr: 6,
  asset: 7,
}

function namesTextOf(b: Block | undefined): string {
  if (!b) return ''
  const aliases = aliasesOf(b)
  return aliases.length > 0 ? aliases.join(' ') : displayNameOf(b).trim()
}

/** 一块的全部可搜字段文本：现有搜索投影（正文/别名/标签/属性值/引用名）＋属性名与 `_belongsTo` 标签名 */
export function searchFieldTextsOf(
  b: Block,
  find: (id: string) => Block | undefined,
): { source: FtsSource; text: string; rank: number }[] {
  const out: { source: FtsSource; text: string; rank: number }[] = []
  for (const s of searchSourcesOf(b, find)) {
    if (s.text.trim() !== '') out.push({ ...s, rank: FIELD_PRIORITY[s.source] })
  }
  const propNames: string[] = []
  for (const key of Object.keys(b.props ?? {})) {
    if (key.startsWith('_')) continue
    const def = find(key)
    const name = def ? primaryAliasOf(def) || displayNameOf(def) || blockLabel(def, find) : ''
    if (name.trim() !== '') propNames.push(name.trim())
  }
  if (propNames.length > 0) {
    const propIdx = out.findIndex((x) => x.source === 'prop')
    const text = propNames.join(' ')
    if (propIdx >= 0) out[propIdx] = { ...out[propIdx]!, text: `${out[propIdx]!.text} ${text}`.trim() }
    else out.push({ source: 'prop', text, rank: FIELD_PRIORITY.prop })
  }
  const rawBelongs = prop<unknown>(b, BELONGS_TO_PROP)
  if (Array.isArray(rawBelongs)) {
    const tagNames: string[] = []
    for (const id of rawBelongs) {
      if (typeof id === 'string') {
        const name = namesTextOf(find(id))
        if (name !== '') tagNames.push(name)
      }
    }
    if (tagNames.length > 0) {
      const idx = out.findIndex((x) => x.source === 'tag')
      const text = tagNames.join(' ')
      if (idx >= 0) out[idx] = { ...out[idx]!, text: `${out[idx]!.text} ${text}`.trim() }
      else out.push({ source: 'tag', text, rank: FIELD_PRIORITY.tag })
    }
  }
  return out
}

/** 全字段 AND（查询已空白切词；每词在任一字段字面/拼音成立） */
export function blockFieldsMatch(
  b: Block,
  rawQuery: string,
  find: (id: string) => Block | undefined,
  extraText?: string,
  opts: { excludeTags?: boolean } = {},
): { rank: HashMatchRank; nameRank: HashMatchRank | null } | null {
  const raw = rawQuery.trim()
  if (raw === '') return null
  const nameRank = bestBlockNameMatch(b, raw, { extraText })
  if (nameRank) return { rank: nameRank, nameRank }

  const fields = searchFieldTextsOf(b, find).filter((f) => !(opts.excludeTags === true && f.source === 'tag'))
  if (extraText && extraText.trim() !== '') {
    const ex = extraText.trim()
    if (!fields.some((f) => f.text.includes(ex))) {
      fields.push({ source: 'content', text: ex, rank: FIELD_PRIORITY.content })
    }
  }
  if (!sourcesTermsMatch(fields, raw)) return null

  const terms = scanTerms(raw)
  const want = normalizeAlias(raw)
  let worst = 0
  let bestPos = Number.MAX_SAFE_INTEGER
  let onlyTag = true
  for (const term of terms) {
    let termBest = Number.MAX_SAFE_INTEGER
    let matched = false
    for (const f of fields) {
      if (!termMatchesText(f.text, term)) continue
      matched = true
      termBest = Math.min(termBest, f.rank)
      if (f.source !== 'tag') onlyTag = false
      const at = f.text.toLowerCase().indexOf(term)
      if (at >= 0) bestPos = Math.min(bestPos, at)
    }
    if (!matched) return null
    worst = Math.max(worst, termBest)
  }
  const lowerFields = fields.map((f) => f.text.trim().toLowerCase())
  const firstTerm = terms[0] ?? want
  const isPrefix =
    (want !== '' && lowerFields.some((s) => s.startsWith(want))) ||
    (firstTerm !== '' && lowerFields.some((s) => s.startsWith(firstTerm)))
  let score = 0
  for (const f of fields) score = Math.max(score, matchScore(f.text, raw) ?? 0)
  const label = blockLabel(b, find)
  return {
    rank: {
      tier: isPrefix ? HashMatchTier.Prefix : HashMatchTier.Substring,
      sub: 0,
      fieldRank: worst + 1,
      sourceRank: onlyTag ? 1 : 0,
      pos: bestPos,
      score,
      isPrimary: 1,
      text: label,
      isPrimaryName: true,
    },
    nameRank: null,
  }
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
